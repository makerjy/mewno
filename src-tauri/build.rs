fn main() {
    #[cfg(target_os = "macos")]
    {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let mut objects = Vec::new();
        for name in ["Notifications", "Playback", "FilePasteboard"] {
            let object = out.join(format!("{name}.o"));
            let mut compiler = std::process::Command::new("clang");
            compiler
                .args([
                    "-fobjc-arc",
                    "-fblocks",
                    "-mmacosx-version-min=14.0",
                    "-c",
                    &format!("../native/{name}.m"),
                    "-o",
                ])
                .arg(&object);
            if let Ok(flags) = std::env::var("CFLAGS") {
                compiler.args(flags.split_whitespace());
            }
            assert!(compiler.status().unwrap().success());
            objects.push(object);
            println!("cargo:rerun-if-changed=../native/{name}.m");
        }
        assert!(std::process::Command::new("ar")
            .arg("rcs")
            .arg(out.join("libnotifications.a"))
            .args(objects)
            .status()
            .unwrap()
            .success());
        println!("cargo:rustc-link-lib=framework=AppKit");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-search=native={}", out.display());
        println!("cargo:rustc-link-lib=static=notifications");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
    }
    tauri_build::build()
}
