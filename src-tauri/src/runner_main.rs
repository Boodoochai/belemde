fn main() {
    if std::env::args().any(|a| a == "--lsp-host") {
        if let Err(error) = sport_ide_core::lsp::cli() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    if let Err(error) = sport_ide_core::runner::cli() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
