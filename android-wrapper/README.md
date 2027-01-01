# CodeConnect for Android

This Android WebView app opens the hosted CodeConnect site at
`https://codeconnect13.lovable.app/app.html`. The wrapper enables file selection for
uploads and grants camera/microphone access only after the Android permission prompt
and only to the CodeConnect origin.

## Build

The GitHub Actions workflow builds an installable debug APK when these files change
on `main`, and uploads it as a 90-day workflow artifact. Install the APK on Android
with permission to install apps from the source used to share it.

This wrapper requires internet access and uses the hosted website; it does not bundle
a separate offline copy of CodeConnect.
