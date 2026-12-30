fn main() {
    // tauri_build はアイコンの変更を見ないので、差し替えても古いまま残ってしまう
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
