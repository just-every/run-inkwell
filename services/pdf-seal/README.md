# Inkwell PDF sealer

Run one service per Inkwell installation on a separate private process or host. It appends a
PAdES-B-B signature to each executed PDF using the installation's document-signing certificate.
It streams the PDF through temporary files and returns the sealed revision to Inkwell for custody.

Install the service dependencies in a Python 3.12 virtual environment with
`python -m pip install -r services/pdf-seal/requirements.txt`.

| Binding | Configure where | Value |
| --- | --- | --- |
| `PDF_SEAL_PKCS12_FILE` | Sealer | Path to a protected PKCS#12 file containing the signing certificate, private key and any issuer certificates. |
| `PDF_SEAL_PKCS12_PASSWORD` | Sealer | Private password for the PKCS#12 file, when required. |
| `PDF_SEAL_TOKEN` | Sealer and Inkwell Worker | The same installation-specific secret, at least 32 non-space ASCII characters. |
| `PDF_SEAL_URL` | Inkwell Worker | The full authenticated service endpoint, ending in `/seal`. Use HTTPS for hosted instances. Local mode also accepts loopback HTTP. |
| `PDF_SEAL_HOST` and `PDF_SEAL_PORT` | Sealer | Optional listener coordinates, defaulting to `127.0.0.1` and `8096`. |

Start the service with `python services/pdf-seal/server.py`. For a hosted Worker, put the
sealer behind an HTTPS reverse proxy on the service host and preserve request and response
content lengths. The service processes one request at a time, with a 256 MiB request limit.
The Worker allows 30 seconds for each seal request. Keep the certificate file and its password
in the sealer's environment and filesystem. Configure the Worker's URL and token as private
bindings, or in the ignored `.dev.vars` file for local development.

Open a sealed download in a PDF signature validator. The validator checks the signature against
the installation certificate and reports certificate trust according to its configured trust
store. Configure trust for a privately issued certificate before relying on the validator's
signer identity result.

The local integration test requires OpenSSL and Poppler's `pdfsig`. With the Python
environment active, run `pnpm run test:pdf-seal` from the checkout
root. Set `INKWELL_SEAL_PYTHON` to the virtual environment's Python executable if it is outside
PATH. The test creates an ephemeral certificate chain and runs the service over loopback.
