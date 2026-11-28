use std::path::Path;

fn main() {
    // The engine is embedded with include_bytes!, so stop early with a clear message when it is missing.
    if !Path::new("../engine/stockfish.exe").exists() {
        panic!("engine/stockfish.exe is missing: run scripts/fetch-engine.ps1 first");
    }
    println!("cargo:rerun-if-changed=../engine/stockfish.exe");
    // The interface is embedded at compile time; rebuild whenever it changes so it never goes stale.
    println!("cargo:rerun-if-changed=../renderer");
    tauri_build::build()
}
