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
        private const int Port = 17420;
        private static readonly string AppUrl = "http://127.0.0.1:" + Port;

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

            // 2. Check if a server is already running on port 17420
            if (IsPortOpen("127.0.0.1", Port))
            {
                try
                {
                    using (ShortWebClient wc = new ShortWebClient())
                    {
                        wc.Encoding = Encoding.UTF8;
                        string health = wc.DownloadString(AppUrl + "/api/health");
                        bool serverIsAdminFalse = health != null && Regex.IsMatch(health, "\"isAdmin\"\\s*:\\s*false", RegexOptions.IgnoreCase);
                        bool needsAdminUpgrade = IsAdministrator() && serverIsAdminFalse;

                        int serverVersion = 0;
                        if (health != null)
                        {
                            Match verMatch = Regex.Match(health, "\"serverVersion\"\\s*:\\s*(\\d+)", RegexOptions.IgnoreCase);
                            if (verMatch.Success)
                            {
                                int.TryParse(verMatch.Groups[1].Value, out serverVersion);
                            }
                        }
                        bool needsVersionUpgrade = health == null || serverVersion < 2;

                        if (needsAdminUpgrade || needsVersionUpgrade)
                        {
                            string apiToken = FetchSessionToken(wc);
                            wc.Headers[HttpRequestHeader.ContentType] = "application/json";
                            if (!string.IsNullOrEmpty(apiToken))
                            {
                                wc.Headers["X-WinPurge-Token"] = apiToken;
                            }
                            wc.UploadString(AppUrl + "/api/shutdown", "POST", "{}");
                            for (int i = 0; i < 30; i++)
                            {
                                if (!IsPortOpen("127.0.0.1", Port)) break;
                                Thread.Sleep(100);
                            }
                        }
                    }
                }
                catch
                {
                }
            }

            // 3. Start local Node backend if not already listening
            if (!IsPortOpen("127.0.0.1", Port))
            {
                StartNodeServer(appDir);
                // Wait up to 10 seconds for the server to bind to the port
                for (int i = 0; i < 100; i++)
                {
                    if (IsPortOpen("127.0.0.1", Port)) break;
                    Thread.Sleep(100);
                }
            }

            // 4. Launch isolated application window (independent profile - never attaches to user's browser)
            OpenIsolatedAppWindow();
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

        private static string FetchSessionToken(ShortWebClient wc)
        {
            try
            {
                string tokenJson = wc.DownloadString(AppUrl + "/api/session-token");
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

        private static void StartNodeServer(string appDir)
        {
            try
            {
                string serverJs = Path.Combine(appDir, "server.js");
                if (!File.Exists(serverJs)) return;
                string nodeExe = FindNodeExecutable();

                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + serverJs + "\"",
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

        private static void OpenIsolatedAppWindow()
        {
            // Dedicated user data directory isolated from personal browser instances
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string profileDir = Path.Combine(localAppData, "WinPurge", "StandaloneProfile");
            try
            {
                if (!Directory.Exists(profileDir))
                {
                    Directory.CreateDirectory(profileDir);
                }
            }
            catch { }

            string[] candidatePaths = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                Path.Combine(localAppData, @"BraveSoftware\Brave-Browser\Application\brave.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(localAppData, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe")
            };

            foreach (string exe in candidatePaths)
            {
                if (File.Exists(exe))
                {
                    try
                    {
                        // Using a separate --user-data-dir runs this in a completely isolated process tree.
                        // It will NEVER attach to, depend on, or terminate with the user's personal browser!
                        string args = string.Format(
                            "--app={0} --user-data-dir=\"{1}\" --window-size=1280,860 --class=WinPurge --app-id=WinPurgeApp --no-first-run --no-default-browser-check --disable-sync --disable-extensions --disable-background-networking --disable-features=BraveP3A,Translate,OptimizationHints",
                            AppUrl,
                            profileDir
                        );

                        ProcessStartInfo psi = new ProcessStartInfo
                        {
                            FileName = exe,
                            Arguments = args,
                            UseShellExecute = true
                        };
                        Process.Start(psi);
                        return;
                    }
                    catch { }
                }
            }

            // Fallback: standard shell launch
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = AppUrl,
                    UseShellExecute = true
                });
            }
            catch { }
        }
    }
}
