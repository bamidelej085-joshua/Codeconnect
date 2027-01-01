# CodeConnect for Android

This Android app bundles the refreshed CodeConnect web interface and Monaco assets, then opens that UI in a secure WebView. Account, chat, reels, shared projects, and signaling requests use the hosted CodeConnect API at `codeconnect13.lovable.app`, so those features require internet access.

The wrapper supports file selection for uploads and grants camera/microphone access only after the Android permission prompt and only to the CodeConnect origin. Reels upload through the app in chunks; hosting storage and network limits still apply.

## Build

The GitHub Actions workflow copies the current `site/` app into the Android assets, builds an installable debug APK, and publishes the APK as a 90-day workflow artifact whenever the Android wrapper or workflow changes on `main`.
