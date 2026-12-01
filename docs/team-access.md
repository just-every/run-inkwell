1. Sign in as owner or admin and open **Settings → People → Invite a member**.
   Enter the person's name and email address and send the invitation. On a
   hosted installation with email delivery configured, the teammate opens
   the emailed invitation and confirms sign-in in their own browser profile.
2. In a local rehearsal with default development mail, invitations are
   recorded and email is suppressed. In a separate browser context on the
   developer's computer, open the private launch link to unlock dev sign-in,
   then go to `/signin` and select the invited person by name. The dev launch link
   is an owner credential, so only the local developer uses it.
   A pending invite is absent from the People list. After the teammate
   joins, refresh Settings to see their active account.
3. The new teammate is a **Viewer**. In **People**, change the role to
   **Sender** if they should work on their own envelopes and have access to
   specific shared records. Open an envelope and use **Shared with** to grant
   **Can view** or **Can view and edit** for that record.
4. Check the result in the teammate's session. Search for a shared envelope
   and an unshared one. Open the shared envelope and check that the controls
   reflect the share. Signer links continue to permit the recipient's own
   signing actions independently of operator editing access.

| Role | Envelope access | Export and restore |
| --- | --- | --- |
| Owner | Read and manage all envelopes | Document TAR including imported custody, installation backup and restore |
| Admin | Read and manage all native envelopes | Document TAR for native envelopes |
| Sender | Own envelopes, shared access, and specific records assigned for approval | Envelope-list CSV for visible records |
| Viewer | Read every native envelope without editing | Envelope-list CSV for visible records |

A Viewer is suitable when someone needs workspace-wide read access. Choose a
Sender and share individual records when someone needs a smaller record scope.
The initial Viewer role takes effect as soon as the invitation is accepted. To
give a teammate access only to selected records from their first session, use
this flow in an empty workspace and set their Sender role before adding
records. The invitation form always starts members as Viewers.
Membership, roles and shares are tied to an installation. After restoring
document custody elsewhere, invite each teammate again, apply their role and
review what should be shared. An old sender ID recorded on an envelope stays
with its audit history. An owner or admin can explicitly share older records
with a new member account.
