### Added

- A custom provider with the id `gemini`, or an id that starts with `gemini-` or `gemini_`, shows the
  Gemini logo in the model picker. When its endpoint has a `/usage` route, the usage rail shows its
  5 hour and weekly limits as "Gemini".
- Settings > Providers has a Gemini Web proxy section. Give the folder of your local proxy, and
  OpenBot starts it with the app, shows whether it runs, and can start, restart or stop it.
- The Gemini Web proxy section takes the proxy's admin password. With it, you can paste a cookie
  export to reconnect the proxy, see whether a Google account is signed in, and the usage rail reads
  the proxy's own `/admin/status.json`.
