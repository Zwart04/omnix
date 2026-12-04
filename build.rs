fn main() {
    println!("cargo:rerun-if-changed=dist/windows/omnix.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let mut res = winresource::WindowsResource::new();
    res.set_icon("dist/windows/omnix.ico");
    res.compile().expect("failed to embed the Windows icon");
}
