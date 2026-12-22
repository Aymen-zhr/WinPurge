using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace WinPurge
{
    internal sealed class ShortWebClient : WebClient
    {
        protected override WebRequest GetWebRequest(Uri address)
        {
            WebRequest req = base.GetWebRequest(address);
            if (req != null) req.Timeout = 2000;
            return req;
        }
    }

    static class Program
    {
        private const int DefaultStartPort = 17420;
        private const int DefaultEndPort = 17435;

        [STAThread]
        static void Main(string[] args)
        {
            string exePath = Assembly.GetExecutingAssembly().Location;
            string appDir = Path.GetDirectoryName(exePath) ?? AppDomain.CurrentDomain.BaseDirectory;

            bool skipUac = false;
            foreach (string a in args)
            {
                if (a == "--no-uac") skipUac = true;
            }

            // 1. Elevate to Administrator if not already elevated
            if (!IsAdministrator() && !skipUac)
            {
                try
                {
                    ProcessStartInfo elevateInfo = new ProcessStartInfo
                    {
                        FileName = exePath,
                        Arguments = "--no-uac",
                        WorkingDirectory = appDir,
                        UseShellExecute = true,
                        Verb = "runas"
                    };
                    Process.Start(elevateInfo);
                    return;
                }
                catch
                {
                    // User declined UAC; continue in standard user mode
                }
            }

            // 2. Resolve port: reuse an existing healthy WinPurge server (via node --open-only),
            //    upgrade an older/non-admin WinPurge instance, or skip non-WinPurge port conflicts.
            int startPort = ResolveInitialPort();
            int endPort = Math.Max(DefaultEndPort, startPort + 15);
            int targetPort = -1;

            for (int p = startPort; p <= endPort; p++)
            {
                if (!IsPortOpen("127.0.0.1", p))
                {
                    targetPort = p;
                    break;
                }

                string appUrl = "http://127.0.0.1:" + p;
                string health = ProbeHealth(appUrl);
                bool looksLikeWinPurge = health != null
                    && health.IndexOf("\"serverVersion\"", StringComparison.OrdinalIgnoreCase) >= 0
                    && health.IndexOf("\"isAdmin\"", StringComparison.OrdinalIgnoreCase) >= 0;

                if (!looksLikeWinPurge)
                {
                    // Occupied by an unrelated process; advance to the next port
                    continue;
                }

                bool serverIsAdminFalse = Regex.IsMatch(health, "\"isAdmin\"\\s*:\\s*false", RegexOptions.IgnoreCase);
                bool needsAdminUpgrade = IsAdministrator() && serverIsAdminFalse;

                int serverVersion = 0;
                Match verMatch = Regex.Match(health, "\"serverVersion\"\\s*:\\s*(\\d+)", RegexOptions.IgnoreCase);
                if (verMatch.Success)
                {
                    int.TryParse(verMatch.Groups[1].Value, out serverVersion);
                }
                bool needsVersionUpgrade = serverVersion < 2;

                if (needsAdminUpgrade || needsVersionUpgrade)
                {
                    TryShutdownExistingServer(appUrl, p);
                    if (!IsPortOpen("127.0.0.1", p))
                    {
                        targetPort = p;
                        break;
                    }
                    continue;
                }

                // Healthy, compatible WinPurge server is already listening: delegate window launch to server.js
                RunNodeOpenOnly(appDir, p);
                return;
            }

            if (targetPort < 0)
            {
                targetPort = GetFreeLoopbackPort();
            }

            // 3. Start local Node backend on targetPort with --open so server.js opens the window once listening
            StartNodeServer(appDir, targetPort, true);
            for (int i = 0; i < 100; i++)
            {
                if (IsPortOpen("127.0.0.1", targetPort)) break;
                Thread.Sleep(100);
            }
        }

        private static int ResolveInitialPort()
        {
            string raw = Environment.GetEnvironmentVariable("WINPURGE_PORT");
            int parsed;
            if (!string.IsNullOrEmpty(raw) && int.TryParse(raw.Trim(), out parsed) && parsed >= 1 && parsed <= 65535)
            {
                return parsed;
            }
            return DefaultStartPort;
        }

        private static string ProbeHealth(string appUrl)
        {
            try
            {
                using (ShortWebClient wc = new ShortWebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    return wc.DownloadString(appUrl + "/api/health");
                }
            }
            catch
            {
                return null;
            }
        }

        private static void TryShutdownExistingServer(string appUrl, int port)
        {
            try
            {
                using (ShortWebClient wc = new ShortWebClient())
                {
                    wc.Encoding = Encoding.UTF8;
                    string apiToken = FetchSessionToken(wc, appUrl);
                    wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                    if (!string.IsNullOrEmpty(apiToken))
                    {
                        wc.Headers["X-WinPurge-Token"] = apiToken;
                    }
                    wc.UploadString(appUrl + "/api/shutdown", "POST", "{}");
                    for (int i = 0; i < 30; i++)
                    {
                        if (!IsPortOpen("127.0.0.1", port)) break;
                        Thread.Sleep(100);
                    }
                }
            }
            catch
            {
            }
        }

        private static int GetFreeLoopbackPort()
        {
            TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
            try
            {
                listener.Start();
                return ((IPEndPoint)listener.LocalEndpoint).Port;
            }
            finally
            {
                listener.Stop();
            }
        }

        private static string FindNodeExecutable()
        {
            string[] possiblePaths = new string[]
            {
                @"C:\ProgramData\nodejs\node.exe",
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\node\node.exe")
            };

            foreach (string p in possiblePaths)
            {
                if (File.Exists(p)) return p;
            }

            // Try resolving from PATH
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                string trimmed = dir.Trim();
                if (!string.IsNullOrEmpty(trimmed))
                {
                    string candidate = Path.Combine(trimmed, "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
            }

            return "node.exe";
        }

        private static string FetchSessionToken(ShortWebClient wc, string appUrl)
        {
            try
            {
                string tokenJson = wc.DownloadString(appUrl + "/api/session-token");
                if (!string.IsNullOrEmpty(tokenJson))
                {
                    Match m = Regex.Match(tokenJson, "\"token\"\\s*:\\s*\"([a-zA-Z0-9_-]+)\"");
                    if (m.Success)
                    {
                        return m.Groups[1].Value;
                    }
                }
            }
            catch
            {
            }
            return null;
        }

        private static bool IsAdministrator()
        {
            try
            {
                WindowsIdentity identity = WindowsIdentity.GetCurrent();
                WindowsPrincipal principal = new WindowsPrincipal(identity);
                return principal.IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch
            {
                return false;
            }
        }

        private static bool IsPortOpen(string host, int port)
        {
            try
            {
                using (TcpClient client = new TcpClient())
                {
                    IAsyncResult result = client.BeginConnect(host, port, null, null);
                    using (WaitHandle waitHandle = result.AsyncWaitHandle)
                    {
                        bool success = waitHandle.WaitOne(TimeSpan.FromMilliseconds(200));
                        if (!success) return false;
                        client.EndConnect(result);
                        return true;
                    }
                }
            }
            catch
            {
                return false;
            }
        }

        private static void RunNodeOpenOnly(string appDir, int port)
        {
            try
            {
                string serverJs = Path.Combine(appDir, "server.js");
                if (!File.Exists(serverJs)) return;
                string nodeExe = FindNodeExecutable();

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + serverJs + "\" --port=" + port + " --open-only",
                    WorkingDirectory = appDir,
                    CreateNoWindow = true,
                    UseShellExecute = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                Process.Start(psi);
            }
            catch
            {
            }
        }

        private static void StartNodeServer(string appDir, int port, bool openWindow)
        {
            try
            {
                string serverJs = Path.Combine(appDir, "server.js");
                if (!File.Exists(serverJs)) return;
                string nodeExe = FindNodeExecutable();
                string args = "\"" + serverJs + "\" --port=" + port + (openWindow ? " --open" : "");

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = args,
                    WorkingDirectory = appDir,
                    CreateNoWindow = true,
                    UseShellExecute = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                Process.Start(psi);
            }
            catch
            {
            }
        }
    }
}
