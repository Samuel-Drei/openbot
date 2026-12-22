### Added

- A custom provider with the id `gemini`, or an id that starts with `gemini-` or `gemini_`, shows the
  Gemini logo in the model picker. When its endpoint has a `/usage` route, the usage rail shows its
  5 hour and weekly limits as "Gemini".
- The Gemini Web proxy is now part of OpenBot. Edit a custom provider with a `gemini` id to see its
  section. With an empty proxy folder, OpenBot uses the built-in proxy, installs it at the first start
  (Python 3.11 or later and Git are necessary), and can start, restart or stop it. You can also give the
  folder of an external proxy.
- The Gemini Web proxy section takes the proxy's admin password. With it, you can paste a cookie
  export to reconnect the proxy, see whether a Google account is signed in, and the usage rail reads
  the proxy's own `/admin/status.json`.
