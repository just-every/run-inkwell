## Docusign eSignature envelope history

1. In Docusign, open **Reports → Envelope Recipient Report**. Keep the default
   columns and add **Sender Account ID**, **Sender Email**, **Recipient ID**,
   and **Recipient Email**. For more detail, also add **Recipient Type**,
   **Sign Date**, **Declined Date**, **Declined Reason**, **Status Changed Date**,
   and **Envelope Voided Reason**. Run the report for one sender account and
   download the CSV. Use English (US) date and time formatting and UTC for
   timestamps without a zone. Use smaller date ranges for files over 200
   recipient rows or 512 KB. [Docusign report columns](https://support.docusign.com/s/document-item?bundleId=cnu1642812012214&language=en_US&topicId=kdr1581533675526.html)
2. As the Inkwell owner, open **Move in → Move in from Docusign**. Upload the
   CSV, enter its **Sender Account ID**, and enter an active owner or
   administrator email for senders who cannot be matched by email.
3. Choose **Preview Docusign report**. Review the assigned owners, any
   skipped records, columns with data that will be skipped, and the fingerprint,
   then approve the import.
   Open **Envelopes → Imported** to find completed, declined, and voided
   envelope history with its recipients, source dates, and reported completion
   duration. Overlapping reports skip previously imported envelopes. Inkwell
   sends no invitations. Records without a source terminal date use the import
   date for retention.

The importer reads envelope and recipient metadata from the CSV. Keep the signed
PDFs and certificates you download from Docusign with your other records.
To try the importer, use
`tests/fixtures/docusign/envelope-recipient-report.csv` with sender account
ID **842617593**.

## PandaDoc Document Analytics CSV

In PandaDoc, open **Reports → Data analytics**, choose a date range, and download
the full CSV. Use the original UTF-8 export with its English headers. Keep each
file within 100 rows and 750,000 bytes. [PandaDoc reporting instructions](https://support.pandadoc.com/en/articles/9714828-reporting)

As the Inkwell owner, open **Move in → Move in from PandaDoc**. Upload the CSV,
preview it, and review the row diagnostics and any columns kept only in the
original CSV. Approve the fingerprint and import
the reviewed CSV. Open **Imported library** to see the provider's document status,
workspace, creator, recipient text and dates. Open **Source CSV fields** to see
the original values for supported columns. Use **Resume job** in the journal
to continue a partial import. Repeating an export creates no duplicate documents.
A later export with changed details for a previously imported document is flagged
as a conflict. An invalid date is kept as source text. Retention uses the source
terminal date when available and the durable import date otherwise.

The CSV carries report history. Download the actual signed PDFs and audit evidence
separately from PandaDoc.

## Dropbox Sign requests and templates

The owner can import completed and declined Dropbox Sign requests, their combined
PDFs with provider audit trails, and supported templates from **Move in**.
Source sender addresses map to active Inkwell members. Choose a fallback administrator
for source owners that cannot be matched; those assignments appear in the review.
Imported records keep their provider provenance and are private to their mapped sender.

1. Select **Dropbox Sign**, enter the API key and fallback administrator, and choose
   **Start account review**.
2. Choose **Review account pages**. Keep the page open while it collects the account.
   Progress survives closing the page, interruption, a provider limit or an expired key.
   Reopen the saved review and supply a current key to continue; a key for another
   source account is refused.
3. Review the total request and template counts, counts by sender and source state, unmapped items and
   fingerprint. A template with an unsupported field type or ambiguous page placement
   is listed for review rather than silently changed.
4. Confirm the review and choose **Approve account import**. Approved pages import in
   the background, one batch each minute. Repeating an interrupted batch creates no
   duplicate records or signing invitations.

**Pause account job** stops further checkpoints until you resume. **Cancel account job**
removes the remaining staged work and keeps records already imported. The provider key
stays only in the open page and outgoing request; it is never saved in the job, logs or
archive. Provider limits pause collection until the displayed retry time. A changed
authorizing owner requires a new review.

Open **Templates** to prepare a new envelope from an imported template. Sending still
requires ordinary review and explicit eligibility confirmation. Retention warnings,
legal holds, erasure and backup restore fences apply to imported requests too. When the
source has no terminal time, the durable import time is labeled as the retention basis.

## Adobe Acrobat Sign Agreements CSV

In Acrobat Sign, open **Reports → New Export → Agreements**. Set the date range
and select **Agreement Id**, **Agreement Name**, **Agreement Status**, **Created
date**, **Sender account** and **Sender email**. Add **Last Event Date** or
**Transaction date** for the report date, and **Signer email**, **Signer first
name** and **Signer last name** for recipient details. Download the ready CSV
and upload it directly. Inkwell reads the English headers and Adobe's
offset-bearing timestamps. Keep one sender account per CSV and use date filters
to stay within 100 agreements, 1,000 rows and 750,000 bytes per file.
[Adobe export instructions](https://helpx.adobe.com/sign/web/users/reporting-and-exporting-data/create-data-export.html)

As the Inkwell owner, open **Move in → Adobe Acrobat Sign Agreements CSV**.
Preview the file, review skipped rows and columns kept only in the original
CSV, approve the fingerprint and choose
**Import reviewed Agreements CSV**. Use **Resume job** in the import journal if
needed, then open **Imported library** to view the agreement status, sender
address, dates and recipients. Re-uploading the same export won't create
duplicate agreements. Keep your original CSV when the preview reports skipped
agreement rows. Inkwell keeps the file fingerprint and eligible agreements
in that case. The library is private to the owner. The CSV carries
report history only. Download signed PDFs and audit reports separately from
Adobe. The report date describes an event or transaction, so the library labels
the first import time as the retention basis when the source terminal time is
unavailable. Admins receive a retention warning without agreement details and
can apply a legal hold using the imported record ID.

## DocuSeal archives

Bring your completed DocuSeal agreements into Inkwell, signed PDFs and provider evidence
included. Moving in is for the owner, and it can be undone.

## What comes across

For each completed DocuSeal submission, Inkwell keeps:

- every **Signed PDF**, byte for byte;
- DocuSeal's audit PDF, kept as the **Provider certificate** and the **Provider audit PDF**;
- the submission's signers, completion time and events, with a SHA-256 fingerprint for
  every file.

Imported agreements live in their own **Imported library**, apart from envelopes signed in
Inkwell. They remain DocuSeal's evidence: Inkwell never presents them as signatures it
witnessed and never creates an Inkwell certificate for them.

## Prepare the archive file

Inkwell reads one JSON file that holds DocuSeal's submission details and the PDF bytes.
It downloads nothing and needs no DocuSeal API key. [The import format](/docs/import-format)
describes the file exactly. Each file can hold up to 100 completed submissions within
750,000 bytes; split larger collections into several files.

To try the flow first, use the synthetic example in the repository,
`tests/fixtures/docuseal/archive.json`.

## Preview, then apply

1. Open the **Move in** tab and choose the file under **DocuSeal archive JSON**.
2. Choose **Run dry-run preview**. Inkwell checks every submission and PDF without saving
   anything, and shows the counts, any diagnostics and the archive's fingerprint.
3. Read the result. Rejected submissions are listed with the reason.
4. Tick the box to confirm you reviewed the counts, diagnostics and fingerprint, then
   choose **Approve fingerprint and apply**.

Inkwell applies exactly the archive you previewed: if the file changes, the fingerprint no
longer matches and the import is refused.

## The import journal

Every import is a job in the **Import journal**, with its state and progress. A large
import applies in steps; if one stops part way, choose **Resume job** to continue from
where it stopped without uploading the file again.

## Undo an import

Choose **Undo this import…** on the job, then **Confirm undo**. Inkwell removes the records
and files that job introduced. The journal entry stays, so you can still see what was
imported and when.

Next: [Back up and restore](/docs/backup-and-restore).
