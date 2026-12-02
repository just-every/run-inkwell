A completed envelope keeps its whole record in one place, and you can check it again at any
time.

## Download the record

Open a completed envelope from **Envelopes**. Its buttons download:

| Button | What you get |
| --- | --- |
| **Original PDF** | The exact file you uploaded, unchanged. |
| **Executed PDF** | A copy of the original with every adopted signature and field value placed on it. |
| **Certificate** | A PDF recording, for each signer, their routing order, how and when they were authenticated (emailed code, sender-provided code or their signed-in Inkwell session) with the IP address and browser, any access code, the disclosure they accepted, the signature they adopted and how, and when they signed; the original and executed PDFs' fingerprints; and every audit event. Times show in UTC and in Eastern time. |
| **Handoff manifest** | The envelope, signers, dates and content fingerprints, to file the record elsewhere by hand. |
| **Audit JSON** | Every event in the envelope's audit trail, including opaque comment metadata without comment text. |
| **Record custody export** | The complete document record and private comment transcripts, for the record holder’s export and custody. Restoring custody does not grant the new owner access to a thread in the app. |

On an installation with a PDF sealer configured, **Artifact integrity** shows the seal on the
completed envelope. The stored combined PDF and individual executed PDFs carry the installation's
PAdES signature. A PDF validator such as Adobe Acrobat can check that the sealed bytes are intact
and identify the signing certificate. The completion certificate records the seal, the
signing certificate fingerprint and the executed PDF fingerprint.

An installation without a sealer continues to produce executed PDFs with SHA-256 fingerprints.
If a configured sealer fails, the final action can be retried when service resumes. A recipient
who can see exactly the pages in a stored component receives that sealed component. When Inkwell
assembles a new extract, the service seals only the selected pages with its current certificate.
Use a PDF validator to check the extract. Inkwell's public fingerprint check covers the stored
combined PDF and completion certificate.

## Copies for everyone who took part

When the last person signs, every signer and every copy recipient you added under
**Receive a copy** gets the executed PDF and certificate by email. By default the email holds
a secure link that only that person can open: they choose **Email me a code**, enter the
six-digit code sent to their own mailbox, and download both files. An owner or admin can
choose **Attached to the email** under **Settings → Completed copies**; files over 10 MB
together still go as a secure link. The completed envelope keeps both files in your account.
Without mail set up, no copies are emailed.

## Check it again

Under **Artifact integrity**, Inkwell shows the SHA-256 fingerprint of the original, the
executed PDF and the certificate. Choose **Verify stored artifacts**: Inkwell recomputes
each fingerprint from the stored bytes and checks every link of the audit chain. A
successful check reads **Integrity checks passed.** with the number of events in the chain.
**Verification details** lists the result for each file.

If a check fails, Inkwell says which file no longer matches.

## Let anyone check a copy

Anyone holding an executed PDF or certificate from this Inkwell can check it at `/verify`,
without signing in. They choose the file and **Verify document**. Inkwell fingerprints the
upload and looks for a completed envelope whose executed PDF or certificate has exactly that
fingerprint, then rechecks that envelope's stored files and audit chain. A match names the
envelope, its completion time and its signers. An altered copy, or any other PDF, reads
**No match.** and shows nothing about any other envelope.

The same check is open to scripts: `POST /api/verify` with the PDF as the body and
`Content-Type: application/pdf` answers `{"match": false, "sha256": …}` or the matching
envelope's title, completion time and signers.

## The audit trail

**Audit trail** lists every step with its time: who prepared, approved, verified an email
code and signed, when the envelope completed and when the certificate was created. Each
event is chained to the one before it, so a missing or edited event breaks the chain and
the verification above reports it.

The fingerprints and chain show that the stored bytes and events are consistent with each
other. They are not an external timestamp: someone with direct control of the database
could replace both.

Next: [Move in from DocuSeal](/docs/move-in).

## Private document comments

While an envelope awaits signature, open **Document comments**, choose a page, write a comment and explicitly select who may read it. Neither the sender nor an owner, admin or edit-share holder receives thread access automatically. Replies keep the chosen audience. Only the thread author can change that audience. A replacement recipient starts a new identity, including when a corrected mailbox is reused, and inherits neither earlier threads nor supplemental acknowledgments. Terminal threads are read-only. Certificates include supplemental titles, fingerprints and acknowledgment times, never comment text.

## Several documents in one envelope

Use **Additional PDF or Word document** while preparing or editing a draft to add up to 20 ordered documents, 100 MiB together after conversion. With a configured converter, Inkwell converts Word documents (.docx) to PDFs and places their text tags as signing fields. Move a document up or down, remove it, or choose **Required to sign**, **Optional to sign** or **View only**. Every required document needs a signature field for every recipient; view-only documents have no signing fields. A matching template offers its fields for the added document, and applies only when you choose it.

Each signer completes all assigned documents in one session. The envelope detail lists originals and executed documents in order; **Executed PDF** downloads the combined record. One certificate covers the individual and combined fingerprints. Copies and templates preserve the document bytes while clearing signatures for the new envelope.
