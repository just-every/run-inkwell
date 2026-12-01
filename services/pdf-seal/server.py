"""Single-installation HTTP service for PAdES baseline PDF seals."""

import hashlib
import hmac
import logging
import os
import re
import shutil
import tempfile
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import BoundedSemaphore
from uuid import uuid4

from cryptography import x509
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_der_private_key
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.sign import fields, signers


MAX_PDF_BYTES = 128 * 1024 * 1024
CHUNK_BYTES = 64 * 1024


def serve():
    token = os.environ.get("INKWELL_PDF_SEAL_TOKEN", "")
    if not re.fullmatch(r"[a-f0-9]{64}", token):
        raise SystemExit("Configure a 32-byte hex INKWELL_PDF_SEAL_TOKEN.")
    authorization = f"Bearer {token}".encode("ascii")
    certificate = os.environ.get("INKWELL_PDF_SEAL_CERT")
    key = os.environ.get("INKWELL_PDF_SEAL_KEY")
    if not certificate or not key:
        raise SystemExit("Configure the certificate and private key file paths.")
    chain = os.environ.get("INKWELL_PDF_SEAL_CHAIN")
    password = os.environ.get("INKWELL_PDF_SEAL_KEY_PASSWORD")
    signer = signers.SimpleSigner.load(
        key, certificate, ca_chain_files=[chain] if chain else None,
        key_passphrase=password.encode() if password else None,
    )
    if signer is None:
        raise SystemExit("The installation signing identity could not be loaded.")
    leaf = x509.load_der_x509_certificate(signer.signing_cert.dump())
    certificate_sha256 = hashlib.sha256(signer.signing_cert.dump()).hexdigest()
    private_key = load_der_private_key(signer.signing_key.dump(), None)
    key_encoding = (Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
    if private_key.public_key().public_bytes(*key_encoding) != leaf.public_key().public_bytes(*key_encoding):
        raise SystemExit("The installation signing certificate and key do not match.")
    del private_key
    slot = BoundedSemaphore()

    class SealHandler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(30)
            super().setup()

        def log_message(self, *_args):
            pass

        def do_POST(self):
            if self.path != "/seal":
                self.send_error(404)
                return
            supplied = self.headers.get("Authorization", "").encode("latin-1")
            if not hmac.compare_digest(supplied, authorization):
                self.send_error(401)
                return
            if self.headers.get("Content-Type") != "application/pdf":
                self.send_error(415)
                return
            length = self.headers.get("Content-Length", "")
            if not re.fullmatch(r"[0-9]{1,9}", length):
                self.send_error(411)
                return
            remaining = int(length)
            if not 0 < remaining <= MAX_PDF_BYTES or self.headers.get("Transfer-Encoding"):
                self.send_error(413)
                return
            if not slot.acquire(blocking=False):
                self.send_error(503)
                return
            try:
                self.seal(remaining)
            finally:
                slot.release()

        def seal(self, remaining):
            with tempfile.TemporaryFile() as source, tempfile.TemporaryFile() as output:
                try:
                    if not leaf.not_valid_before_utc <= datetime.now(UTC) < leaf.not_valid_after_utc:
                        self.send_error(503)
                        return
                    while remaining:
                        chunk = self.rfile.read(min(remaining, CHUNK_BYTES))
                        if not chunk:
                            self.send_error(400)
                            return
                        source.write(chunk)
                        remaining -= len(chunk)
                    source.seek(0)
                    field_name = f"InkwellSeal-{uuid4().hex}"
                    metadata = signers.PdfSignatureMetadata(
                        field_name=field_name,
                        subfilter=fields.SigSeedSubFilter.PADES, md_algorithm="sha256",
                        reason="Inkwell envelope completion",
                    )
                    signers.PdfSigner(
                        metadata, signer,
                        new_field_spec=fields.SigFieldSpec(field_name),
                    ).sign_pdf(IncrementalPdfFileWriter(source), output=output)
                    output.seek(0, os.SEEK_END)
                    size = output.tell()
                    if size > MAX_PDF_BYTES:
                        self.send_error(413)
                        return
                except (BrokenPipeError, ConnectionResetError, TimeoutError):
                    return
                except Exception:
                    self.send_error(422, "The PDF could not be sealed")
                    return
                output.seek(0)
                self.send_response(200)
                self.send_header("Content-Type", "application/pdf")
                self.send_header("Content-Length", str(size))
                self.send_header("Inkwell-Signer-Certificate-SHA256", certificate_sha256)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                try:
                    shutil.copyfileobj(output, self.wfile, CHUNK_BYTES)
                except (BrokenPipeError, ConnectionResetError, TimeoutError):
                    return

    host = os.environ.get("INKWELL_PDF_SEAL_HOST", "127.0.0.1")
    port = int(os.environ.get("INKWELL_PDF_SEAL_PORT", "8792"))
    with ThreadingHTTPServer((host, port), SealHandler) as server:
        print(f"Inkwell PDF seal ready on port {server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    # The HTTP response and logs must never contain a document or an identity path.
    logging.disable(logging.CRITICAL)
    serve()
