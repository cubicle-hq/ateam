# Connect Cubicle

**Connect Cubicle** opens the Dashboard for approval in one Cubicle organization.
Ateam receives a dedicated application credential. The desktop implementation
is in `apps/desktop/src/main/cubicle.ts`.

The desktop defaults to the staging controller and uses the SDK packaged with the app.

## Connection flow

1. Ateam starts a device request at `POST /v1/auth/device` for client `ateam`. It requests `boxes:read`, `boxes:write`, `boxes:exec`, `boxes:connect` and `boxes:delete`.

2. Show `userCode` in the app, then open `verificationUriComplete` with
   `shell.openExternal`. The person signs in to the Cubicle Dashboard, picks the
   organization and selects **Authorize Ateam**. Approving needs the owner or admin role in
   that organization.
3. Poll `POST {API}/v1/auth/device/token` with `{ deviceCode }` every `interval` seconds,
   until `expiresIn` runs out. On success you receive
   `{ token, tokenType: "api_key", expiresAt, connection: { id, applicationId, org: { id, name }, permissions } }`.
4. Store `token` encrypted with Electron `safeStorage`, in the main process only. Never
   send it to the renderer. Store `connection` and `expiresAt` next to it.
5. Use `Authorization: Bearer <token>` for every Cubicle call. `GET /v1/me` returns
   `apiKey.connection` and the one organization in `orgs` (with `boxCreateAllowed`).

After saving the approved connection, the desktop checks for its reusable image and starts a build when one
is missing. This runs in the main process while the connection form displays progress.

An agent can start the same flow; the person still approves it in the browser.

## Error codes (`error.code` in the JSON body)

| Code                      | When                                 | Ateam does                                                   |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------ |
| `authorization_pending`   | Polling, not yet answered            | Keep polling                                                 |
| `access_denied`           | The person chose Cancel              | Show "Not connected", offer Connect again                    |
| `expired_token`           | 10 minutes without an answer         | Offer Connect again                                          |
| `invalid_grant`           | Code used or unknown                 | Start over                                                   |
| `connection_revoked`      | Revoked in the Dashboard (401)       | Delete the stored token, show "Reconnect Cubicle"            |
| `connection_expired`      | The 90-day key expired (401)         | Run the flow again; the same connection and Boxes are kept   |
| `insufficient_permission` | A route needs an ungranted permission (403); `detail.required` names it | Ask to reconnect with that scope |
| `api_key_not_allowed`     | A route applications can never use   | Bug in Ateam; do not retry                                   |

## Provisioning

The staging SDK handles box creation, golden forks, pause, snapshots and key registration. The desktop uses the SSH gateway reported by the SDK, with a per-box identity and OpenSSH host key checks. For deployments without an SSH gateway it uses the CLI tunnel and pinned configuration.

## Behaviour to know

- Ateam acts as **its own account** in the organization (shown as `ORG/ateam-xxxxxx`), not
  as the person. It manages only the Boxes it created. The person's own CLI login is not
  granted those Boxes automatically.
- A connection is bound to one organization. To use another organization,
  connect again and choose it.
- Each Mac that connects gets its own key; connecting again does not log out other Macs.
- Revoking (Dashboard → Account → Connected applications) cuts off API access and open
  tunnels immediately. Boxes stay in the organization.

## UI states

Not connected (**Connect Cubicle** button) → Waiting for browser (shows the code, has
Cancel and "Open browser again") → Connected (organization, permissions, expiry,
**Disconnect**) → Reconnect needed (revoked, expired or missing permission).
**Disconnect** deletes the stored token locally. To revoke the connection in
Cubicle, use **Account → Connected applications** in the Dashboard.

## Verification

Connect through the browser against staging. Create a Box in the approved organization and
reach it over SSH through the tunnel. Check that revoking in the Dashboard puts Ateam in the
reconnect state.
