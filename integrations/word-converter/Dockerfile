FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-writer fonts-liberation python3 \
 && rm -rf /var/lib/apt/lists/*

COPY convert.py /usr/local/bin/inkwell-word-converter.py
USER 65532:65532
ENTRYPOINT ["python3", "/usr/local/bin/inkwell-word-converter.py"]
