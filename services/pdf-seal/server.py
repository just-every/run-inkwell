"""Private Inkwell PDF sealing service. Run one instance per installation."""

import hashlib
import hmac
import os
import shutil
from http.server import BaseHTTPRequestHandler, HTTPServer
from tempfile import TemporaryFile
from uuid import uuid4

from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.sign import fields, signers


MAX_PDF_BYTES = 256 * 1024 * 1024
CHUNK_BYTES = 64 * 1024


def main():
    token = os.environ["PDF_SEAL_TOKEN"].encode("ascii")
    if len(token) < 32 or not all(33 <= byte <= 126 for byte in token):
        raise SystemExit("PDF_SEAL_TOKEN must contain at least 32 non-space ASCII characters.")
    password = os.environ.get("PDF_SEAL_PKCS12_PASSWORD")
    signer = signers.SimpleSigner.load_pkcs12(
        os.environ["PDF_SEAL_PKCS12_FILE"], passphrase=password.encode() if password is not None else None
    )
    if signer is None:
        raise SystemExit("The installation's signing certificate could not be loaded.")
    fingerprint = hashlib.sha256(signer.signing_cert.dump()).hexdigest()
    expected_authorization = b"Bearer " + token

    class SealRequest(BaseHTTPRequestHandler):
        timeout = 30

        def log_message(self, *_args):
            # Keep request headers, paths and document contents out of logs.
            pass

        def reply(self, status, length=0):
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(length))
            if status == 200:
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Inkwell-Signer-Certificate-SHA256", fingerprint)
            self.end_headers()

        def do_POST(self):
            if self.path != "/seal":
                self.reply(404)
                return
            authorization = self.headers.get("Authorization", "").encode("latin-1")
            if not hmac.compare_digest(authorization, expected_authorization):
                self.reply(401)
                return
            if self.headers.get_content_type() != "application/pdf":
                self.reply(415)
                return
            length = self.headers.get("Content-Length", "")
            if self.headers.get("Transfer-Encoding") or not length.isdecimal() or len(length) > 10:
                self.reply(411)
                return
            remaining = int(length)
            if not 0 < remaining <= MAX_PDF_BYTES:
                self.reply(413)
                return

            with TemporaryFile() as source, TemporaryFile() as sealed:
                try:
                    while remaining:
                        chunk = self.rfile.read(min(remaining, CHUNK_BYTES))
                        if not chunk:
                            self.reply(400)
                            return
                        source.write(chunk)
                        remaining -= len(chunk)
                    source.seek(0)
                    pdf = IncrementalPdfFileWriter(source)
                    field_name = f"InkwellSeal-{uuid4().hex}"
                    metadata = signers.PdfSignatureMetadata(
                        field_name=field_name, md_algorithm="sha256", subfilter=fields.SigSeedSubFilter.PADES
                    )
                    signers.PdfSigner(
                        metadata, signer, new_field_spec=fields.SigFieldSpec(sig_field_name=field_name)
                    ).sign_pdf(pdf, output=sealed)
                except Exception:
                    self.reply(422)
                    return

                self.reply(200, sealed.seek(0, os.SEEK_END))
                sealed.seek(0)
                shutil.copyfileobj(sealed, self.wfile, length=CHUNK_BYTES)

    with HTTPServer(
        (os.environ.get("PDF_SEAL_HOST", "127.0.0.1"), int(os.environ.get("PDF_SEAL_PORT", "8096"))),
        SealRequest,
    ) as server:
        print(f"Inkwell PDF sealer listening on port {server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
