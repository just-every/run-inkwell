"""Convert one DOCX per job over a private Unix socket in a networkless container."""

import http.server
import os
from pathlib import Path
import shutil
import signal
import socketserver
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile

MAX_BYTES = 25_000_000
MAX_EXPANDED_BYTES = 200_000_000
MAX_XML_BYTES = 2_000_000
DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
MAIN_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"

LOCKED_PROFILE = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
 <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
  <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
  <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
 </item>
</oor:items>
"""


class InvalidDocument(Exception):
    pass


class ConversionLimit(Exception):
    pass


def package_xml(archive, entry):
    if entry.file_size > MAX_XML_BYTES:
        raise ConversionLimit()
    return ET.fromstring(archive.read(entry))


def check_docx(source):
    with zipfile.ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > 4096 or sum(entry.file_size for entry in entries) > MAX_EXPANDED_BYTES:
            raise ConversionLimit()
        names = {entry.filename.casefold() for entry in entries}
        if len(names) != len(entries) or "word/document.xml" not in names:
            raise InvalidDocument()
        types = package_xml(archive, archive.getinfo("[Content_Types].xml"))
        if not any(item.get("PartName") == "/word/document.xml" and item.get("ContentType") == MAIN_TYPE
                   for item in types):
            raise InvalidDocument()
        for entry in entries:
            if entry.flag_bits & 1 or entry.filename.casefold().endswith("/vbaproject.bin"):
                raise InvalidDocument()
            if entry.filename.endswith(".rels"):
                for link in package_xml(archive, entry):
                    if link.get("TargetMode", "").casefold() == "external" and not (
                        link.get("Type", "").endswith("/hyperlink")
                    ):
                        raise InvalidDocument()


def convert(source, job):
    profile = job / "profile"
    (profile / "user").mkdir(parents=True)
    (profile / "user" / "registrymodifications.xcu").write_text(LOCKED_PROFILE, encoding="utf-8")
    with subprocess.Popen(
        [
            "soffice", f"-env:UserInstallation={profile.as_uri()}", "--headless",
            "--infilter=Office Open XML Text", "--convert-to", "pdf:writer_pdf_Export",
            "--outdir", str(job), str(source),
        ],
        cwd=job,
        env={"PATH": "/usr/bin:/bin", "HOME": str(job), "TMPDIR": str(job), "LANG": "C.UTF-8",
             "SAL_USE_VCLPLUGIN": "svp"},
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True,
    ) as process:
        try:
            status = process.wait(timeout=45)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
            raise
    pdf = job / "source.pdf"
    if status or not pdf.is_file() or not pdf.stat().st_size:
        raise InvalidDocument()
    if pdf.stat().st_size > MAX_BYTES:
        raise ConversionLimit()
    return pdf


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        # Requests, document names, and converter output are private.
        pass

    def do_POST(self):
        if self.path != "/convert":
            self.send_error(404)
            return
        if self.headers.get("Content-Type") != DOCX_TYPE:
            self.send_error(415)
            return
        length = self.headers.get("Content-Length", "")
        if not length.isascii() or not length.isdecimal() or len(length) > 9:
            self.send_error(411)
            return
        size = int(length)
        if not 0 < size <= MAX_BYTES:
            self.send_error(413)
            return
        with tempfile.TemporaryDirectory(prefix="inkwell-word-") as directory:
            job = Path(directory)
            source = job / "source.docx"
            try:
                data = self.rfile.read(size)
                if len(data) != size:
                    self.send_error(400)
                    return
                source.write_bytes(data)
                del data
                check_docx(source)
                pdf = convert(source, job)
            except ConversionLimit:
                self.send_error(413)
                return
            except (InvalidDocument, zipfile.BadZipFile, ET.ParseError, KeyError, RuntimeError, NotImplementedError):
                self.send_error(422)
                return
            except (OSError, subprocess.TimeoutExpired):
                self.send_error(503)
                return

            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(pdf.stat().st_size))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with pdf.open("rb") as output:
                shutil.copyfileobj(output, self.wfile)


class Converter(socketserver.UnixStreamServer):
    request_queue_size = 4

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(15)
        return connection, address

    def handle_error(self, *_):
        # A disconnected client can close the socket before receiving its reply.
        pass


def main():
    socket = Path("/run/inkwell/converter.sock")
    socket.unlink(missing_ok=True)
    with Converter(str(socket), Handler) as server:
        socket.chmod(0o660)
        server.serve_forever()


if __name__ == "__main__":
    main()
