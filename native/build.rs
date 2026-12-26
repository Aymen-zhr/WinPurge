use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

fn build_manifest(level: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity
    version="2.1.0.0"
    processorArchitecture="*"
    name="com.winpurge.native"
    type="win32"
  />
  <description>WinPurge</description>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="{level}" uiAccess="false" />
      </requestedPrivileges>
    </security>
  </trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
    </windowsSettings>
  </application>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}}" />
      <supportedOS Id="{{1f676c76-80e1-4239-95bb-83d0f6d0da78}}" />
    </application>
  </compatibility>
</assembly>
"#
    )
}

fn compile_windows_resources() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR missing"));
    let profile = env::var("PROFILE").unwrap_or_default();
    let exec_level = if profile == "release" {
        "requireAdministrator"
    } else {
        "asInvoker"
    };

    let manifest_path = out_dir.join("winpurge.manifest");
    fs::write(&manifest_path, build_manifest(exec_level)).expect("failed to write manifest");

    let icon_src = manifest_dir.join("assets").join("icon.ico");
    let icon_dst = out_dir.join("icon.ico");
    fs::copy(&icon_src, &icon_dst).expect("failed to copy icon.ico into OUT_DIR");

    let rc_path = out_dir.join("winpurge.rc");
    let rc_content = "1 ICON \"icon.ico\"\n1 24 \"winpurge.manifest\"\n";
    fs::write(&rc_path, rc_content).expect("failed to write rc file");

    let res_obj = out_dir.join("winpurge_res.o");
    let status = Command::new("windres.exe")
        .current_dir(&out_dir)
        .arg("--use-temp-file")
        .arg("-i")
        .arg("winpurge.rc")
        .arg("-O")
        .arg("coff")
        .arg("-o")
        .arg("winpurge_res.o")
        .status()
        .expect("failed to invoke windres.exe (ensure MinGW bin is on PATH)");

    if !status.success() {
        panic!("windres.exe failed with status {status}");
    }

    println!("cargo:rustc-link-arg-bins={}", res_obj.display());
}

fn main() {
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=ui");

    compile_windows_resources();

    let libraries = HashMap::from([("lucide".into(), PathBuf::from(lucide_slint::lib()))]);
    let config = slint_build::CompilerConfiguration::new()
        .with_style("fluent".into())
        .with_library_paths(libraries);
    slint_build::compile_with_config("ui/main.slint", config)
        .expect("failed to compile Slint UI");
}
