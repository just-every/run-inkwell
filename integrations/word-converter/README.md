# Inkwell Word converter

Run one converter for each company installation. The Worker sends DOCX bytes to
a configured HTTPS endpoint and receives the converted PDF. Inkwell stages that
PDF under the sender's session for preview, field inspection and template
matching, and freezes it when the sender saves. Source Word files are processed
in temporary storage inside the converter. The hourly cleanup removes unsaved
converted PDFs once they are 24 hours old.

## Run the container

On the HTTPS proxy's host, build the supplied image and create the private
socket directory. Give the proxy worker access to group 65532 and restart the
proxy after changing group membership.

```sh
docker build -t inkwell-word-converter integrations/word-converter
sudo install -d -m 0770 -o 65532 -g 65532 /run/inkwell-word
docker run -d --name inkwell-word-converter --restart unless-stopped --init \
  --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --memory 768m --pids-limit 64 --cpus 1 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=320m \
  --mount type=bind,source=/run/inkwell-word,target=/run/inkwell \
  inkwell-word-converter
```

Create the socket directory on boot if the host clears `/run`. The converter
runs as UID and GID 65532 and only listens on the Unix socket. Each job uses a
fresh LibreOffice profile with macros disabled, a 45-second conversion limit,
and temporary files removed when the request ends. The service processes one
job at a time. It accepts up to 25 MB per DOCX and per output PDF and rejects
encrypted or malformed packages and linked external resources other than
hyperlinks.

## Configure the HTTPS proxy and Inkwell

Use a dedicated HTTPS endpoint and a bearer credential unique to the company.
For example, in the Nginx TLS server, place the following location. The included
private config file contains the authorization check shown below it. Keep it
readable only to the proxy administrator and replace the placeholder with the
installation's bearer credential.

```nginx
location = /convert {
    access_log off;
    limit_except POST { deny all; }
    include /etc/nginx/private/inkwell-word-auth.conf;
    client_max_body_size 25000000;
    proxy_set_header Authorization "";
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_buffering off;
    proxy_read_timeout 70s;
    proxy_pass http://unix:/run/inkwell-word/converter.sock:/convert;
}
```

```nginx
if ($http_authorization != "Bearer REPLACE_WITH_INSTALLATION_CREDENTIAL") {
    return 401;
}
```

Set `WORD_CONVERTER_URL` to the full HTTPS URL ending in `/convert` and
`WORD_CONVERTER_TOKEN` to the matching credential in the Worker's private
environment. For a Run Edit Run local checkout use its private `.dev.vars`.
The converter needs only its socket and temporary storage. The proxy keeps
the bearer credential outside the container. PDF uploads work with or without
these settings.
