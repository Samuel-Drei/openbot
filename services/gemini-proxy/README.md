# Gemini Web proxy

An OpenAI-compatible gateway to `gemini.google.com` that uses your browser cookies.

The source is from [Avasz/gemini-web-to-openai-proxy](https://github.com/Avasz/gemini-web-to-openai-proxy)
(commit `9e20a76`, MIT, see `LICENSE`), plus `app/usage_api.py` for the usage meter.
It installs `gemini_webapi` (AGPL-3.0) from `requirements.txt` at the first start; OpenBot does not ship it.

OpenBot runs it from Settings > Providers > your `gemini` custom provider > Edit. Its virtual
environment, cookies and state are in the `gemini-proxy` folder of the OpenBot user data.
