# Changelog

All notable changes to the Bee Flow Nextcloud connector will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The Nextcloud App Store reads the entry whose heading matches `<version>` in `appinfo/info.xml`.

## [Unreleased]

## [2.1.2] - 2026-12-29

### Security

- Updated how the Talk bot verifies deliveries from AppAPI. Update Bee Flow through Nextcloud Apps and keep the existing connector volume and bot registration. For manual deployments, follow the [update instructions](https://github.com/Bee-Flow/Bee-Flow/blob/main/docs/docs/connector/troubleshooting.md#manual-install) before starting the new container. Replacing only the image leaves Talk delivery disabled.

### Changed

- The standard image retains the bundled web app for offline and API-only upgrades. An optional `--build-arg BEEFLOW_SLIM_IMAGE=1` build uses a configured web app or a read-only mount. A missing interface now shows a retry page.
- A blank or invalid Nextcloud settings field preserves the web app URL for the same server across restarts. Editing the URL in setup keeps the existing organisation binding.

## [2.1.1] - 2026-12-16

### Changed

- **The built-in Bee Flow interface now comes from the same source revision as the Nextcloud connector.** This keeps the interface available for self-hosted setups without a separate web app URL.

### Added

- **Bee Flow opens in the language you set in Nextcloud.** The Nextcloud page hands its language to the Bee Flow frame inside the browser, in the part of the address after the `#`, so it is not sent to the Bee Flow server. A language you pick in Bee Flow itself still wins.
- **Automations can start on new mail in Nextcloud Mail.** The connector registers Mail's new-message event (`OCA\Mail\Events\NewMessageReceivedEvent`) with `webhook_listeners` and forwards it to Bee Flow as `mail.new`. What it forwards is the account, mailbox and message ids, the subject and when the message came in; never the body, the addresses or the attachments. Bee Flow reads the sender and whether there are attachments itself, as the owner of the mailbox. On a Mail version that cannot send this event to webhooks, or without Mail, the registration is skipped and logged, which is not an error, and Bee Flow reads new mail on its own schedule instead. Mail sends the event when it synchronises a mailbox, so a message reaches Bee Flow at the pace of that synchronisation (the background jobs of Nextcloud).
- **Bee Flow can show which Windmill flows listen to this Nextcloud.** When an organisation administrator opens the Windmill import in Bee Flow, the Bee Flow server asks the connector (`/hooks/windmill-inventory`, signed with the tenant key like the other calls from the server) which `webhook_listeners` rows belong to Windmill, from the Flow app or from a Windmill server of its own. The connector answers per flow with the workspace, the flow's path, the events it listens to and whether a row has an event filter. The row's address, its token, its headers and credentials, the filter itself and the user filter stay in Nextcloud. The rows are only read, never changed: a Windmill trigger is switched off in Windmill. Without a chosen Bee Flow server the call is refused and nothing is read.
- **The setup page shows how to install and update Bee Flow with Docker.** Under **Self-hosted server**, "No Bee Flow server yet? Install one with Docker" gives the command for the Bee Flow installer, a container published with every Bee Flow release that asks its questions in the terminal, generates every secret on that machine and prints a pairing code. An **Update** tab gives the command that updates an install, and **Other ways** the same installer as a script, the self-host script, Docker Compose and Kubernetes. The commands are fixed text: the page puts nothing of yours into them.
- **The setup page finds a Bee Flow server on the same machine.** While no server is chosen, an administrator who opens the setup page sees "A Bee Flow server answers at …" when one runs on the Docker host or under the container name `beeflow-server`, on port 3001, with a button that fills in the address. Nothing is chosen by it: the pairing code and Connect still follow.

### Fixed

- **A long App Studio step stopped after one minute.** An app step answers only when it is done, and an AI step that reads a stack of documents takes minutes; the connector gave up waiting after 60 seconds and the app said the step failed. App steps now get 7 minutes. Every other request keeps the 60-second guard (`BEEFLOW_UPSTREAM_HEADERS_TIMEOUT_MS`).

## [2.0.0] - 2026-11-10

### Changed, read before updating
- **A new install connects to nothing until an administrator chooses.** After installing, a Nextcloud administrator opens Bee Flow and chooses where it runs: Bee Flow Cloud or your own server. Until that choice nothing is sent to any Bee Flow server and nothing is created anywhere. Everybody else who opens Bee Flow in the meantime reads "Bee Flow is not set up yet. Ask your Nextcloud administrator to open Bee Flow and choose where it runs."
- **"Bee Flow server" (`BEEFLOW_API_BASE_URL`) has no default and accepts the word `cloud`.** Leave it empty and the administrator chooses after installing. Fill it in only to fix the choice at install time: the URL of your own server, or the word `cloud` for Bee Flow Cloud. A value given there cannot be changed from inside Nextcloud. The address `https://server.beeflow.nl` in that field is not a choice by itself; for Bee Flow Cloud type `cloud`.
- **An install that is connected keeps its server.** There is nothing to do after the update, and the connector does not register again. On a `manual-install` daemon, where you start the container yourself, update in this order: stop the old container, run `occ app_api:app:update bee_flow --info-xml <info.xml of this version>`, then start the new container. Nextcloud reads the routes of this version when that command runs (troubleshooting guide, "Where you start the container yourself").
- **An install that never finished connecting shows the picker.** An administrator opens Bee Flow and chooses the server. A code that was e-mailed before the update cannot be entered any more; a new one is sent after the choice.
- **An install with a pasted tenant key and no server address needs one click.** When `BEEFLOW_TENANT_KEY` was filled in at install without a server address, an administrator opens Bee Flow and chooses the server; the key is then taken into use as it is. A pasted key next to the Cloud address keeps working without a step.
- **Install-time values are changed by registering the app again.** The deploy options at install, or `occ app_api:app:register bee_flow <daemon> --env NAME=VALUE`, set them, and Nextcloud passes the same values again on every update. To change one, run `occ app_api:app:unregister bee_flow` (without `--rm-data`, so the data volume with your binding is kept) and register again with the new `--env` values. On a `manual-install` daemon stop the container before unregistering and start it again when you register. The options added in this release take a value on an existing install the same way.
- **Going back to 1.7.0 doubles push triggers.** This version registers its webhook rows in a form the older one does not recognise, so the older one adds a second set and automations fire twice until the connector is updated again.

### Added
- **The setup page checks a server before it is chosen.** On a first choice it asks the address for its health first. When no Bee Flow server answers there, nothing is saved and nothing is sent, and the page says which it was: server unreachable or certificate not trusted. Before you press Connect the page shows what connecting sends and to which host: the names and e-mail addresses of the Nextcloud's administrators, its address, instance id and version. After Connect it reports the outcome: connected to your organisation, a code was e-mailed, or the failure. Server unreachable, certificate not trusted, version mismatch, pairing code required and pairing code not accepted are named, also in Dutch. The page shows the state of the connection whenever it is opened: connected, a code was e-mailed, or the failure with what to do.
- **A pairing code can be entered together with the choice of a self-hosted server**, so a Nextcloud joins an existing organisation in one step.
- **"No change (keep the current connection)" in the settings form.** It is the default of the Bee Flow form in the Artificial Intelligence section of the administration settings (some Nextcloud versions label that section Assistant), and with it selected the form asks for nothing. A server counts as chosen there once an administrator makes the form name another server than it did; a server the form already names while none is chosen stays without effect, also after a restart, and the web app URL alone never chooses one. The address of the server in use written another way (a trailing slash, capitals in the host, the default port) is the same server: the connection is left as it is, at the poll and after a restart. A switch from the form that does not happen is tried again once a Bee Flow server answers at that address; until then the connection in use is not touched. The form's description says what choosing a server sends, and a first choice made there checks the address in the same way as the setup page.
- **A self-hosted Bee Flow server with a certificate from your own certificate authority** (`BEEFLOW_SERVER_CA_CERT`). Give the PEM certificate or chain, or the path of a PEM file inside the container. It is added to the default certificate authorities and used for the connection to the Bee Flow server only; certificate verification stays on. A certificate that does not verify is reported as "certificate not trusted", with the name of this option.
- **An outbound proxy for the connection to the Bee Flow server** (`HTTPS_PROXY`, `NO_PROXY`). The proxy only tunnels: the server's certificate is still verified end to end. Nextcloud is always reached directly. The log shows the proxy's host and port, never its credentials, and when the proxy cannot be reached the Bee Flow server is reported unreachable; there is no fallback to a direct connection.
- **Five advanced options can be set at install.** `BEEFLOW_NC_PROXY_MAX_BODY_MB` (100, 0 means no cap), `BEEFLOW_NC_PROXY_MAX_INFLIGHT_MB` (512, 0 means no cap), `BEEFLOW_UPSTREAM_HEADERS_TIMEOUT_MS` (60000, 0 means off), `LOG_LEVEL` (info) and `BEEFLOW_SIG_SKEW_SECONDS` (300, between 30 and 900). Left blank, the connector's default applies; a value the connector cannot use is ignored. `LOG_LEVEL` applies to the container log in the plain-text form the image writes, and to the JSON form.
- **An account without an e-mail address gets a clear page.** Bee Flow needs an e-mail address for every user. Once the connector is connected, an account without one reads "Your Nextcloud account has no e-mail address" with where to add it, in English or Dutch. Setup and the administrator pages work without an address.
- **The diagnostics show push triggers and the organisation.** `setup/diagnostics` reports whether the webhook rows are registered, how many deliveries arrived since the connector started and when the last one came in, how many events the Bee Flow server accepted and when it last did (`forwarded`, `lastForwardedAt`), the name of the organisation the connector is linked to when the server issued the key (with a tenant key given at install there is none to report), and the last failure to connect with its code. Its `state` is `ok` when connected. Somebody who is not a Nextcloud administrator gets `{"canConfigure":false}` from it and nothing of the diagnosis; the administrator check is the connector's own. `setup/status` reports what made the choice of server.

### Changed
- **After connecting, Bee Flow opens by itself.** When a connect made on the setup page succeeds, or a code was e-mailed, the page continues to Bee Flow a moment later, so an administrator lands on the organisation set-up without another click. The **Open Bee Flow** button stays.
- **The setup page looks like the rest of Bee Flow.** The same cards, fields and buttons as the Studio screens, more contrast, the chosen option outlined, and the honey of the logo on the connect button, the focused field and the chosen option. No emoji in the texts.
- **Push triggers no longer need Nextcloud to reach its own public address.** Nextcloud delivers them to the connector through AppAPI (directly or through HaRP), so they also work on a Nextcloud that cannot call its own public name, and `allow_local_remote_servers` is not needed for them. Rows registered by an earlier version are rewritten in place the first time the connector registers after the update. Nextcloud waits three seconds for the answer to a delivery; the connector answers within two and finishes forwarding afterwards. A delivery that gets no answer shows in `nextcloud.log` as `Webhook(<id>) call failed`, and one the connector answers with an error as `Webhook(<id>) returned unexpected status code <code>`.
- **The App Store listing says what the app requires**: AppAPI with a Docker deploy daemon, HaRP recommended. It cannot be installed on managed or shared hosting without Docker.
- **A first choice stays when connecting fails.** When the server answered the check but connecting then fails (it asks for a pairing code, for example), the connector stays on that server and shows the failure with what to do. Until the connection is made, Bee Flow in the top bar opens the setup page for an administrator, with that failure, and a short notice for everybody else. A switch away from a working server still goes back to that server when the new one does not connect; the setup page then names the failure of the other server, and nothing is tried again on the server in use.
- **The setup page does not change a server that is fixed at install time**, and says so.
- **Messages name your server and the setup page.** When the Bee Flow server or Nextcloud cannot be reached, the message names the server that is configured: in the heartbeat, in `setup/diagnostics`, in the answer of a setup action and in `bootstrap-last-error.json` on the data volume. When Bee Flow Cloud cannot reach Nextcloud, it says that Cloud needs a Nextcloud reachable from the internet (directly or through a tunnel, entered as public Nextcloud URL on the setup page). When your own server cannot reach Nextcloud, it names the address the connector reports and says what to set on that server (`NEXTCLOUD_ALLOW_PRIVATE_HOSTS=1` for an address on a private network). A server that asks for a pairing code, or does not accept the one that was entered (`pairing_code_invalid`), is named with its address, and the text says to enter a code on the setup page; the same text is in the answer, in the diagnostics, in the heartbeat and in the file. Instructions for an install-time value point to the deploy options or to registering the app again.
- **A failure of the connector's own connection to Nextcloud has its own name.** `nc_cert_untrusted` when the connector does not trust the certificate of Nextcloud, `nc_unreachable` when Nextcloud does not answer; the error names the cause, and nothing is sent to the Bee Flow server in either case.
- **A switch that goes back leaves the record of the server in use.** `setup/diagnostics` reports the failed switch under `rejectedSwitch`, with the server it was about; `lastError` is always about the server in use. A switch the settings form asked for is reported for as long as the form names that server.
- **The Talk bot is registered once a Bee Flow server is known**, not before. It asks Nextcloud to register the bot once at each start; on a Nextcloud without Talk that request is refused, the connector logs that chat triggers are unavailable, and no bot exists.
- **A tenant key given at install comes with the instance id of this Nextcloud.** The connector reads the id from Nextcloud, so push triggers, the Talk bot, Assistant tasks and app menu entries run on such a key as they do on a key the server issued.
- **The page Nextcloud frames arrives whole on a manual-install daemon.** Nextcloud adds a nonce to the script tags of `index.html`; the connector leaves room for it, so the setup page and the web app load from the top bar with or without compression on the web server.
- **`BEEFLOW_EMBED_BASE_URL` fixes the web app host only when it holds a URL.** Any other text is logged and ignored, like an unusable `BEEFLOW_API_BASE_URL`.
- **A public Nextcloud URL saved before a server is chosen is kept** and used when the server is chosen.
- **`BEEFLOW_NC_PUBLIC_URL` fixes the public Nextcloud URL only when it holds a URL.** Any other text is logged and ignored, and the field on the setup page stays free. A URL there is fixed: the setup page shows it locked and saving another one answers `409` (`env_locked`).
- **The web app's runtime settings reach the app inside Nextcloud.** The settings script of the web app (`beeflow-runtime.js`) is loaded from the web app host that serves the app; a web app without one gets an empty script from the connector.
- **The log reports a refused framing origin only for another origin.** A frame on the app's own address, also when that differs from `NEXTCLOUD_URL`, is allowed and not reported. The connector knows its own address from what the browser says about the request (`Sec-Fetch-Site`) and, for a Nextcloud on plain http where the browser says nothing, from the host name the request arrived on.
- **Assistant task polling asks less of Nextcloud.** A poll asks with one request whether a provider has a task, and starts its workers once there is one. When Nextcloud refuses the request (the app is being registered again, or Nextcloud limits the address), the other providers are not asked in that round and the next rounds wait longer, from 30 seconds up to five minutes, until Nextcloud answers again.
- **Log lines about install-time values read alike.** Each ignored value is logged once with the value, without a user name or password; `setup/status` names `envApiBaseUrl` only when the value fixes the server.
- **Other users get the app once the onboarding wizard is finished.** After connecting, an organisation administrator finishes the wizard in the web app; until then the Bee Flow server answers other users with `NC_ONBOARDING_PENDING`. The setup guide says so.
- **`BEEFLOW_JWT_TTL_SECONDS` is kept between 30 and 900 seconds.**

### Fixed
- **The setup page shows the server in use.** The badge and the selected card follow the server the connector talks to, whatever made the choice.
- **Choosing a server, or "Clear organisation cache", on an install with a tenant key given at install keeps that key** and completes instead of going back.

## [1.7.0] - 2026-11-10

### Changed
- **Supported Nextcloud versions are now 33 to 35.** Nextcloud 32 reached end of life in September 2026 (last release 32.0.15), so listing it promised support that could not be honoured. An installation on Nextcloud 32 keeps the connector version it has and gets no newer one until Nextcloud is upgraded.

### Security
- **The install and enable hooks now require Nextcloud's shared secret.** `/init` and `/enabled` used to answer a caller without it, limited to three calls per fifteen minutes, so another container on the Nextcloud docker network could make the connector re-run its registrations against your Nextcloud. Nextcloud signs both calls on every supported version (32 to 35), so they are now refused with a 401 otherwise. If Nextcloud and the container hold different secrets, the install now fails with that error instead of appearing to succeed.

- **The connector runs as an unprivileged user.** The container still starts as root for the steps that need it (the trust store and the certificates HaRP mounts) and then runs the connector itself as `node`; its storage is handed to that user at start. Set `BEEFLOW_RUN_AS=root` to keep the old behaviour.
- **Registering again with Bee Flow proves the existing binding.** When the connector drops its key and registers again, it signs the request with the key it held, and Bee Flow releases an existing binding only to that proof. A connector that can no longer prove it (lost storage, for example) asks for a pairing code instead of silently taking the binding over.
- **The metadata-address block also covers the hexadecimal IPv6 form.** A server address such as `[::ffff:a9fe:a9fe]` is the cloud metadata address `169.254.169.254` written differently and was not recognised as such.

### Fixed
- **An Assistant answer that Nextcloud did not accept is sent again.** When Nextcloud answered the result of a task with an error, the connector dropped it without a log line and the task kept spinning. It now retries twice and logs what Nextcloud answered.
- **A long Talk answer with an emoji at the cut is delivered.** Answers are cut at Talk's 32,000 characters; when the cut fell in the middle of an emoji, Talk refused the whole message and the person who asked got nothing.
- **A Nextcloud that is still starting when the connector boots is no longer taken for one with a self-signed certificate.** The boot-time certificate check treated every failed connection (refused, no DNS, timeout, a plain-HTTP port) as an untrusted certificate, which put an install with a valid public certificate in the relaxed, pinned posture and, since 1.6.6, recorded a certificate pin under that wrong decision. The check now tells a certificate problem from a connection problem, retries an unreachable Nextcloud for up to 30 seconds (`BEEFLOW_NC_TLS_PROBE_BUDGET_MS`), and keeps strict verification when it stays unreachable. A certificate the public roots trust is never pinned, also when the relaxed posture is active, and supersedes an older self-signed pin. A peer that closed mid-handshake used to hang the boot check.
- **Many requests of one person at once no longer each ask Nextcloud who they are.** When the cached account of a user had just expired, every request of a page load made its own account lookup, and on installs that reach the connector through Nextcloud's PHP proxy those lookups could wait behind the very requests that caused them until they timed out, which showed the sign-in screen. Concurrent lookups for one account now share a single call, an expired account is used at once and refreshed behind the request, and a throttled (429) or timed-out (408) answer from Nextcloud is retried like a network error instead of being taken as a verdict on the account.
- **The connector's state files survive a crash while they are written.** The binding key and the pending and error files were emptied before they were rewritten, so a crash or a reader at that moment saw an empty file and the connector could lose its binding. They are now written to a temporary file and moved into place.

## [1.6.7] - 2026-10-28

### Fixed
- **A short hiccup between the connector and Nextcloud no longer logs you out of the embedded app.** When the connector could not look up your Nextcloud account for a moment, every request of the next minute was refused and the app showed its sign-in screen. The lookup is now retried once, and if Nextcloud still does not answer, the account the connector saw last (up to a day ago) is used.
- **Signing in through a popup (Google, Microsoft) inside Nextcloud works again.** Since 1.6.5 the connector dropped the header that carries such a session, so every request after the popup was anonymous.

## [1.6.6] - 2026-10-28

### Security
- **Self-signed Nextcloud certificates are now pinned.** When your Nextcloud uses a self-signed certificate, the connector used to accept any certificate, so someone who could intercept its traffic to Nextcloud could read the app secret. It now remembers the certificate it saw first and refuses a different one, before anything is sent. After a planned renewal, accept the new certificate on the connector's setup page (it shows the new key), or delete `nc-trust/pins.json` in the connector's data folder and restart it. If Nextcloud uses an internal CA, set "Nextcloud CA certificate" (`BEEFLOW_NC_CA_CERT`) instead.

### Fixed
- **After a switch to a self-hosted server, the app in Nextcloud no longer comes from beeflow.nl.** It is loaded from your own web app address (a new optional field in both server pickers), or from the copy built into the connector when you leave that empty. Bee Flow Cloud is not contacted on page loads.
- **Everyone in a Talk room keeps their own conversation with the bot.** Follow-up questions kept their context only for the first person who asked; now each person has their own thread per room, and nobody sees another person's context.

### Added
- **Dutch translations.** The Files menu entries, the Bee Flow settings under Settings → Artificial Intelligence, the bot's replies in Talk and the Assistant's error messages follow each user's Nextcloud language (English and Dutch).
- **Calendar triggers for colleagues.** Calendar events now include the calendar's owner and who it is shared with (no names), so an automation can also react to a colleague's change in a calendar its owner can see. Requires a Bee Flow server that supports this; older servers keep calendar triggers to the person who made the change.
- **File events say whether they are about a file or a folder**, instead of Bee Flow guessing from the name.

## [1.6.5] - 2026-10-28

### Security
- **The connector no longer sends your Nextcloud app secret to Bee Flow.** Requests the connector passed on to the Bee Flow server and to beeflow.nl carried the secret that AppAPI uses to authenticate the app. The connector now forwards only a fixed list of harmless headers. See "After updating" below.
- **"Rotate tenant key" now really issues a new key.** The old key stops working, and the setup page shows the old and the new fingerprint.
- **Stricter request checks.** Requests from sibling subdomains can no longer trigger changes, and oversized uploads are refused before they are read into memory.

### Fixed
- **The Bee Flow bot stays in your Talk conversations** across restarts and updates, and it registers cleanly on every start, instead of failing with an error (#281).
- **The bot answers only when you @mention it**, and it answers Talk promptly.
- **"Cloud or self-hosted" under Settings → Artificial Intelligence now works.** A server switch takes effect without a restart, and a failed switch goes back completely. Switching to a server that asks for an email code shows the code screen.
- **Assistant providers and Files menu entries appear as soon as Bee Flow is connected**, also after a late email code. The Files menu entries open Bee Flow instead of a "page not found".
- **Automatic triggers keep working after the key changes**, and no longer fire twice after you change the public Nextcloud address.
- **If Bee Flow was unreachable when the connector first started, it retries by itself.**
- **Many open chats no longer block other requests**, and the built-in copy of the app is used when beeflow.nl answers with an error.
- **Moving, copying and restoring files through Bee Flow works** (they returned "403 Forbidden").
- **Webhook listeners register even while Nextcloud is still starting up.**

### Added
- Settings for administrators who need them (0 means off or no limit): `BEEFLOW_UPSTREAM_MAX_SOCKETS` (default 0), `BEEFLOW_BOOTSTRAP_RETRY_MS` (60000), `BEEFLOW_NC_PROXY_MAX_BODY_MB` (100) and `BEEFLOW_NC_PROXY_MAX_INFLIGHT_MB` (512).

### After updating
Rotate the app secret once: run `occ app_api:app:unregister bee_flow` (without `--rm-data`, so your settings and tenant key stay) and then `occ app_api:app:register bee_flow --wait-finish`. On a `manual-install` daemon stop the container before unregistering and start it again, with the new secret, when you register. Unregistering removes the Talk bot, so add "Bee Flow" to your conversations again once. Webhooks, Assistant providers and Files menu entries come back on their own.

## [1.6.4] - 2026-10-28

### Security
- **Request handling is updated to body-parser 2.4.0 and qs 6.16.1.** Both fix ways in which a specially crafted request could keep the connector busy.

### Fixed
- **"Clear organisation cache" on the setup page now reports the name of the Bee Flow organisation the connector is linked to.** The name in its result was always empty.

### Changed
- **The connector's log lines share one structured format**, so they are easier to search and to send to a log system.

## [1.6.3] - 2026-10-21

### Security
- **The connector now runs on Node.js 22.23.4**, the security release of 20 October 2026. It fixes flaws in how certificates are checked when the connector connects to Nextcloud and to Bee Flow, in decompressing Brotli data, and in reusing kept-alive connections. OpenSSL and the trusted certificate list are updated along with it.
- **undici 8.12.3**, the HTTP client the connector uses to reach Nextcloud, with the latest security fixes.
- **The tunnel client that connects the connector to HaRP is rebuilt with Go 1.27.3**, which stops trusting the same compromised certificate authority.

### Removed
- **"Start a Bee Flow automation…" is no longer offered in the Files menu.** It never reached a release; a Nextcloud that got it from a development build loses the entry the next time the connector starts.

## [1.6.2] - 2026-09-26

### Fixed
- **The chat screenshot in the App Store listing is now the new one.** The App Store keeps its own copy of every screenshot, so the chat image replaced in 1.6.1 went on showing the old picture. It now has a new address, which the App Store picks up.

## [1.6.1] - 2026-09-26

### Changed
- **New screenshots in the App Store listing.** They now show Bee Flow where you use it, inside Nextcloud: a chat that reads an invoice from your files, an automation that handles new invoices, and a form built in Bee Flow Studio.

## [1.6.0] - 2026-09-14

### Added
- **Apps published to the Nextcloud app menu appear right away.** Until now the connector only looked for newly published apps every two minutes, so an owner who ticked *Show in the Nextcloud app menu* had to wait — and got no word on whether it had worked. Bee Flow now tells the connector the moment something changes, the connector registers the icon on the spot, and the owner is told to reload Nextcloud to see it. The periodic check remains as a safety net (now every five minutes) for a Bee Flow server that predates this release or a message that did not get through.

### Fixed
- **App pages opened from the app menu now actually load.** The page behind a Studio app's icon was framed on a path Nextcloud does not decorate with its script permissions, so the app's own start-up script was blocked and the page stayed blank. On HaRP installs it also still went through Nextcloud's PHP layer, which buffers every live stream the app opens. Both are fixed the way the main Bee Flow entry was fixed in 1.5.0.

## [1.5.1] - 2026-08-28

### Fixed
- **Talk replies work again.** The assistant's Talk bot never answered. Nextcloud verifies the bot's signature itself and then forwards the message to Bee Flow with its own app credentials, but the connector was still looking for the original signature — which by then is gone — and rejected every real message. It now checks the credentials Nextcloud actually sends.
- **Assistant tasks no longer sit unstarted after a restart.** When Nextcloud handed Bee Flow a task, the call was refused because it carries no user — it comes from the server itself, not a person. Nothing picked the work up afterwards either, so a task queued at the wrong moment waited indefinitely. Both are fixed, and the periodic catch-up sweep now starts when the connection is established rather than only at boot.
- **A refused registration is no longer recorded as a success.** Nextcloud answers some refusals with an OK status and puts the real verdict inside the response. The app menu, embedded script and settings form all read only the outer status, so a rejected registration was logged as registered and never retried. All three now read the real result.
- **A flood of forged requests can no longer cut Nextcloud off from Bee Flow.** Two public addresses counted bad attempts before checking whether a request was genuine, against a single shared budget. Anyone could spend that budget with invalid requests and the real server's next legitimate call would be turned away — and because only a successful call clears the counter, the block held for the rest of the window and renewed for as long as the flood continued. That took out file access and, on the second address, every Deck, Files and Calendar trigger on the instance. Both now verify first and charge only genuine failures, so a valid request is never refused because of someone else's.

## [1.5.0] - 2026-08-21

### Added
- **Choose what Bee Flow may reach in your Nextcloud.** Under Settings → Integrations → Nextcloud, each person can now share individual folders, calendars, address books, boards, conversations, task lists, mail accounts, tables and forms with the assistant — or switch an integration off entirely — the way you would share with a colleague. Every row says what it is set to in plain words, and *Revoke all Nextcloud access* takes everything back in one click. The limits are enforced on the server for chats, automations, scheduled tasks and apps alike, so they hold wherever the assistant runs, and every change is written to the audit log. Nothing changes for existing users until they narrow something.
- **Runs on Nextcloud's new HaRP deployment.** On a HaRP install the app is now reached directly instead of through Nextcloud's PHP layer. This matters beyond speed: with the old route every open chat stream occupied one PHP worker for as long as it stayed open, so enough simultaneous conversations could exhaust the pool and slow Nextcloud itself — not just Bee Flow. Nextcloud is retiring the old deployment method in version 35; this release is ready for it.

### Fixed
- **Opening Bee Flow inside Nextcloud is markedly faster.** Every request from the embedded app was paying costs the standalone app never did — a full settings-table read, a database write that nothing ever read back, and a fresh network handshake per file. Page loads also ran three start-up requests one after another instead of together. All four are gone.
- **The theme no longer flashes when the app opens inside Nextcloud.** The embedded page was served in a way that made Nextcloud's security policy block the small script that applies your theme before the first paint. It now loads correctly, so the app appears in the right colours immediately.
- **Repeated rejected callbacks are now visible instead of silent.** If the Bee Flow server's clock drifts, or its key is rotated on only one side, its calls back into Nextcloud start failing — and on HaRP a run of them can get the server's address temporarily blocked, which stops file access and user syncing altogether. Administrators now see the cause, with a warning, under Setup → diagnostics.

### Changed
- **Supported Nextcloud versions are now 32 to 35.** Nextcloud 31 reached end of life in February 2026, so listing it promised support that could not be honoured.
- Nextcloud now rate-limits repeated failed attempts against the webhook endpoint, the one connector address authenticated by a fixed secret.
- The permissions documentation has been rewritten. It described an install-time permissions dialog that Nextcloud removed some releases ago, which meant it explained a safeguard that no longer existed. It now sets out plainly what Nextcloud does and does not limit, and what Bee Flow enforces itself.

## [1.4.2] - 2026-08-15

### Changed
- **Apps in the Nextcloud app menu now show their own icon.** An app published to the top bar appeared as a plain letter tile; it now shows the icon its owner picked in Bee Flow — the same one the app has everywhere else. Apps whose icon cannot be matched still fall back to the letter tile. Existing entries pick the icon up automatically within a few minutes of updating; nothing needs re-publishing.

## [1.4.1] - 2026-08-15

### Fixed
- **Apps published to the Nextcloud app menu never actually appeared.** The menu entry Bee Flow asked Nextcloud to create had a name longer than Nextcloud's 32-character limit, so Nextcloud refused every one of them — and because the refusal arrives inside an otherwise-successful response, Bee Flow recorded it as done and never tried again. The name is now well within the limit, an app name longer than 32 characters is shortened instead of taking the whole entry down with it, and a refusal from Nextcloud is now treated as the failure it is (logged with the reason, and retried on the next sync). Anyone who ticked "Show in the Nextcloud app menu" on 1.4.0 gets their icon within two minutes of updating — no need to re-publish.

## [1.4.0] - 2026-08-15

> Note: 1.2.0 and 1.3.0 were released from the public `Bee-Flow/connector`
> repo on 2026-08-12 (Assistant agent provider, Files right-click menu, Deck
> triggers, Talk bot fixes) — see that repo's CHANGELOG for their entries.
> This feature therefore ships as 1.4.0.

### Added
- **Bee Flow Studio apps in the Nextcloud app menu.** An app built in Bee Flow's App Studio can now be published straight into Nextcloud's top bar: the app owner ticks "Show in the Nextcloud app menu" when publishing, and the connector adds a menu entry with the app's own icon that opens the app on its own page inside Nextcloud — forms, buttons, data grids and automations all working through your Nextcloud sign-in, with the app's audience and role rules enforced exactly as inside Bee Flow. Renaming, unpublishing or deleting the app updates or removes the menu entry automatically (within a couple of minutes). Everyone on the Nextcloud sees the icon; only the audience the owner chose can use the app — others get a clear "not available to you" screen.

## [1.1.0] - 2026-08-12

### Added
- **Ask Bee Flow directly in a Talk conversation.** Add the "Bee Flow" bot to any Talk conversation, then mention it — "@Bee Flow, what changed in my calendar today?" — and it answers inline, using the same assistant that powers the app, with read-only access scoped to your own Nextcloud account. The bot only sees conversations a moderator has added it to. (Nextcloud does not list bots in the "@" autocomplete, so type the name; the mention still works.)

### Fixed
- **The embedded app could open blank, or drop you on a sign-in screen, right after install.** While Bee Flow was finishing its one-time setup, the app's own files were being rejected before it could load, so nothing rendered — and the one screen that completes setup never appeared. The app shell and its assets now always load, and the verification screen shows as intended.
- **The Bee Flow icon was missing from the Files right-click menu.** The entries ("Ask Bee Flow about this", "Summarise with Bee Flow", "Run a Bee Flow routine…") pointed at an icon path that was not served, so they appeared without the bee. They now show the icon.
- **Bee Flow did not appear as an AI provider for Nextcloud's Assistant.** One provider registration was rejected because of a metadata mismatch, which left the Assistant showing "No provider found". All Bee Flow task types — including the agent behind the Assistant's chat — now register correctly.
- **The self-hosted server address in Settings could fight an address set at install time.** When both were set and disagreed, the connector repeatedly tried to switch targets and briefly lost its connection on each attempt. An address supplied at install time now takes precedence, and the Settings picker is informational while it is set.

## [1.0.2] - 2026-08-11

### Fixed
- **Sending a chat message could fail silently.** The reply appeared as an empty message with no error — nothing on screen said anything had gone wrong. Several separate causes have been fixed:
  - **Compressed replies were corrupted.** If any hop in front of the Bee Flow server compressed the streamed reply, the connector forwarded the compressed bytes but removed the header that tells the browser to decompress them, so the browser saw unreadable data and showed nothing. The connector now asks the Bee Flow server not to compress streamed replies, and no longer strips that header if a reply arrives compressed anyway.
  - **Messages could be rejected before reaching Bee Flow.** Depending on how Nextcloud forwarded the request, the connector could produce a request that describes its own length in two contradictory ways, which the Bee Flow server is required to reject. Sending a message, renaming a chat and other write actions could fail as a result. The request is now always framed one way.
  - **Renaming a chat (and other `PATCH` actions) never worked in Nextcloud.** Nextcloud's app proxy cannot forward `PATCH` requests at all, so these silently failed only inside the embedded app. They are now sent in a form Nextcloud can forward, and restored by the connector before reaching Bee Flow.
- **The message input box could be cut off at the bottom of the window.** The embedded frame's height assumed Nextcloud's toolbar is exactly 50px tall. Where it isn't — a Nextcloud version with a different layout, browser zoom, or an extra navigation row — the difference was taken off the bottom of the app, hiding the composer and making it look as if messages could not be sent. The frame now measures its own position and re-measures on resize.
- **A stalled Bee Flow server left requests hanging forever.** If the server accepted a request but never answered, the connector waited indefinitely with nothing shown to the user. It now gives up after 60 seconds (configurable via `BEEFLOW_UPSTREAM_HEADERS_TIMEOUT_MS`) while still allowing chat replies to stream for as long as they need.
- **Requests could be forwarded without credentials during setup.** While the tenant key was still being provisioned, or if the Nextcloud user lookup failed, API calls from the app were mistaken for ordinary page loads and passed on to Bee Flow with no authentication instead of reporting the problem. They now fail with a clear error, and only genuine page loads fall back to the app shell.

### Changed
- **App route definitions updated for newer Nextcloud releases.** Nextcloud's AppAPI changed how it matches an app's declared routes and kept the old behaviour only as a deprecated fallback. The route list now matches both forms, so the connector keeps working when that fallback is removed — without it, health checks, install hooks and Bee Flow's callbacks into Nextcloud would have started failing after a Nextcloud upgrade.

## [1.0.1] - 2026-06-30

### Added
- **"Bee Flow frontend" deploy option (`BEEFLOW_EMBED_BASE_URL`).** The embedded app's frontend (SPA shell) host is now settable in the App Store deploy options, alongside the existing "Bee Flow server" (API) field. Self-hosters who point the server at their own / a non-Cloud environment can now point the embedded UI at the matching frontend host (e.g. `https://dev.beeflow.nl`) so the embed runs the same build as their server. Defaults to `https://beeflow.nl` (Bee Flow Cloud) — unchanged behaviour when left at the default.

## [1.0.0] - 2026-06-05

### Changed
- **First stable release — general availability.** Bee Flow for Nextcloud graduates to the stable App Store channel. No code changes since 0.1.44; this release marks the 1.0 milestone. What's in it: the embedded app always reflects the latest Bee Flow web client (the connector proxies the app shell from Bee Flow Cloud, with the bundled copy kept as an offline fallback), and all Files / Calendar / Contacts / Tasks / Mail / Deck / Notes / Talk write actions work through the connector.

## [0.1.44] - 2026-06-05

### Changed
- **The embedded app now always reflects the latest Bee Flow web client — no connector update needed.** The in-Nextcloud UI used to be baked into the connector image at build time, so new features shipped to Bee Flow only appeared in the embedded view after a full connector release that every Nextcloud then had to update to. The connector now proxies the app shell from Bee Flow Cloud (the same way it already proxies API calls), so a web-client deploy reaches the embedded view immediately. The bundled copy is kept as an offline fallback, served automatically if the cloud is unreachable.

## [0.1.43] - 2026-06-05

### Fixed
- **Calendar (and other) write actions through the connector now work.** Creating/updating/deleting calendar events failed because the request path contains an `@` (event UIDs end in `@host`, and calendars can be named like emails such as `name@domain`). The proxy in front of the connector percent-decodes the URL (`%40` → `@`) before the signature is verified, so the callback HMAC no longer matched. The signature is now computed over the **decoded** path on both ends, making it invariant to the proxy's encoding; reads were unaffected and keep working.

## [0.1.42] - 2026-06-05

### Fixed
- **The Bee Flow logo now shows on the in-Nextcloud apps overview tile.** The tile preview pointed at an SVG, which Nextcloud's app list can't render (SVG previews are off by default), so it fell back to a generic gear icon. The hero screenshot and its thumbnail are now raster PNGs.

## [0.1.41] - 2026-06-05

### Fixed
- **Write actions through the connector now work.** App actions that send a JSON body (Deck cards, Notes, Mail, user status, Talk) were reaching Nextcloud with an empty body, because the request body was consumed during signature verification and not forwarded. The parsed body is now re-streamed to Nextcloud, so these write actions carry their payload through the proxy.

## [0.1.40] - 2026-06-01

### Changed
- **App Store listing copy only — no functional change.** Made the self-hosting option explicit: you can run Bee Flow fully on your own servers, with a link to the [self-hosting guide](https://docs.beeflow.ai/self-hosting) and a note to point this connector at your own Bee Flow server URL.

## [0.1.39] - 2026-06-01

### Changed
- **App Store listing copy only — no functional change.** Made the "How it works" section state explicitly that the connector connects to **Bee Flow Cloud**, our hosted service running on **Scaleway** with all servers located in **the Netherlands (EU)** (reinforcing the same note already in the one-click-install and data-flow sections).

## [0.1.38] - 2026-06-01

### Changed
- **App Store listing copy only — no functional change.** Removed pricing/payment references from the listing (the "unlock premium features / paste a license key / pricing" paragraph and the "paid tiers" line) to comply with the Nextcloud App Store's policy on directly offering paid services.

## [0.1.37] - 2026-06-01

### Changed
- **App Store listing copy only — no functional change.** Added a Support section: users can email **info@beeflow.nl** for help with Bee Flow Cloud or with getting Bee Flow running on a self-managed / self-hosted Nextcloud.

## [0.1.36] - 2026-06-01

### Changed
- **App Store listing copy only — no functional change.** Simplified the prerequisites note to lead with "install in one click from the App Store" (most Nextclouds, including All-in-One and managed/hosted setups, need no setup) and demoted the deploy-daemon detail to a short link. Made it explicit that the one-click install connects your Nextcloud to **Bee Flow Cloud**, our hosted service running on **Scaleway** with all servers located in **the Netherlands (EU)**, and added an EU data-residency line to the data-flow disclosure.

## [0.1.35] - 2026-06-01

### Changed
- **Every Nextcloud admin is set up in Bee Flow at install, not just the one who installed.** On bootstrap the connector now discovers **all** members of Nextcloud's `admin` group that have an email and hands the full list to Bee Flow, which provisions each as an organisation admin. Previously only the first admin found was provisioned, so other admins could be blocked from the setup wizard. (Admins count as normal user seats; if the plan's seat cap is reached the extra admins are skipped and the install still succeeds. Older Bee Flow servers that don't yet understand the list fall back to the single primary admin — no breakage.)

## [0.1.34] - 2026-05-31

### Changed
- **Any Nextcloud admin can now complete the Bee Flow setup wizard**, not just the one admin discovered at install. Each per-user request now carries a signed `nc_admin` claim derived from the user's Nextcloud `admin`-group membership, so every NC admin is recognised as an organisation admin and can run onboarding. The claim is signed with the per-install tenant key, so a non-admin cannot forge it. (Pairs with the matching Bee Flow server change; no action needed on existing installs.)

## [0.1.33] - 2026-05-31

### Fixed
- **A fresh install now connects on the first try, even while Nextcloud's AppAPI auth is still warming up.** On a brand-new ExApp install, Nextcloud's AppAPI rejects the connector's shared-secret calls with `997 "AppAPI authentication failed"` for the first few seconds — its ExApp registration (and the secret it shares with the connector) hasn't propagated yet. The connector's install steps — admin-user lookup (which drives organisation provisioning), the top-menu / embedded-script / settings-form registrations, and init-status reporting — previously ran once and failed during that window, so the embedded app only came up if Nextcloud happened to re-run `/init` after auth had settled. When it didn't, the app stayed on "Sign in to continue" with every request 403'ing. These control-plane calls now **retry through the warm-up window** with capped exponential backoff (the 401/997 signature and transient network errors only), so a fresh install converges in a single pass. Real failures (404/409/500, a genuine 401 without the 997 marker, config errors) still fail fast, and per-request browser traffic is unaffected.

## [0.1.32] - 2026-05-31

### Fixed
- **First install now connects reliably** (was: "Sign in to continue" with every request 403'ing). On a fresh install the connector triggered its SaaS bootstrap from several places at once (container start, the `/init` lifecycle hook, the settings poll) before the tenant-key cache was written, firing multiple parallel "provision" requests. Against a multi-replica Bee Flow server each request could mint a different tenant key, so the connector cached a different key than the server stored and every per-user request was rejected with **403**. Bootstrap is now **single-flighted**: concurrent callers share one in-flight provision, so exactly one tenant key is minted and the connector and server always agree. An explicit admin reset (Setup → clear cache / repoint server / apply pairing code) still forces a fresh provision.

## [0.1.31] - 2026-05-31

### Fixed
- **Nextcloud WebDAV-based tools now work** (Files, Calendar/CalDAV, Contacts/CardDAV). These call back into Nextcloud through its AppAPI proxy, which forwards standard HTTP methods but rejects WebDAV verbs (PROPFIND/PROPPATCH/REPORT/MKCOL/MOVE/COPY) with **405** — so "List files" and similar failed with `Nextcloud PROPFIND failed (405)`. The server↔connector calls now tunnel those verbs over `POST` + `X-HTTP-Method-Override`, and the connector restores the real method (verified over the same HMAC) before calling Nextcloud, where WebDAV works. OCS-based tools were unaffected. Per-user impersonation is unchanged: each request still acts only as the signed-in Nextcloud user.

### Added
- **Clear organisation cache & re-bootstrap** action on the connector Setup page (admin-only). Drops the cached tenant key and re-bootstraps — the recovery path when this Nextcloud is bound to a Bee Flow organisation that was deleted/recreated server-side (symptom: the app loads but every request 401s). Re-binds to the existing org if present, otherwise provisions a fresh one; rolls back automatically on failure.

### Security
- The connector's admin Setup actions (clear-cache, rotate tenant key, apply pairing code, repoint server, diagnose) are now explicitly **ADMIN-gated** in the ExApp manifest instead of falling through to the USER-level catch-all — a non-admin can no longer trigger org-wide resets. The email-verification endpoints stay USER-level (gated by the one-time emailed code, before a tenant key exists).
- The connector now strips its internal routing headers (`X-Beeflow-NC-Uid`, `X-HTTP-Method-Override`) from requests before they reach Nextcloud.

## [0.1.30] - 2026-05-30

### Fixed
- The connector now installs and shows its top-bar icon on Nextcloud instances served with a **self-signed or internal-CA TLS certificate** (common on local / on-prem setups, e.g. Nextcloud All-in-One behind a `tls internal` reverse proxy or a `*.nip.io` test domain). Previously every connector→Nextcloud call failed certificate verification, so bootstrap never completed and the top-bar entry never registered. On first start the connector now does a strict TLS handshake to Nextcloud and, **only when that certificate does not already verify**, relaxes verification **for the Nextcloud origin alone** (via an origin-scoped HTTP dispatcher). Valid public / Let's Encrypt certificates are untouched, and the Bee Flow server channel — and every other TLS peer — stays fully verified (a public self-signed certificate still correctly fails). A HaRP/OS-mounted Nextcloud CA, when present and valid, is pinned instead of relaxing. Runs in all deploy modes (manual-install, HaRP FRP-tunnel, HaRP direct).

### Added
- `BEEFLOW_NC_CA_CERT` (optional, advanced) — paste your Nextcloud's PEM CA/root to pin an explicit trust anchor (verification stays on) instead of relying on automatic first-start trust.
- `BEEFLOW_NC_TLS_PIN` (optional, advanced, default `auto`) — set to `off` to disable automatic trust of a self-signed/internal Nextcloud certificate in security-strict environments (then only a valid certificate or `BEEFLOW_NC_CA_CERT` is accepted).
- `/setup` diagnostics now report the Nextcloud TLS posture (`ncTls.mode`) and, on a self-signed/internal-CA Nextcloud, a warning that on an **AIO + HaRP** deployment the embedded app stays blank until HaRP and Nextcloud's own PHP also trust the certificate (the connector can only fix its own connector→Nextcloud hop).
- `scripts/aio-trust-local-cert.sh` — local-testing helper that makes a Nextcloud All-in-One trust a self-signed/internal-CA certificate (adds the CA to the Nextcloud container and recreates the read-only HaRP container with `SSL_CERT_FILE`), so ExApps load their embedded UI on a local AIO+HaRP box. Not needed in production with a valid certificate.

## [0.1.29] - 2026-05-30

### Changed
- Removed the "Public beta — testing in progress" banner from the App Store description.

## [0.1.28] - 2026-05-30

### Changed
- Clearer **Advanced deploy options** help text in the Nextcloud App Store so admins understand the choice before installing: the default "Bee Flow server" is **Bee Flow Cloud** (`https://server.beeflow.nl`) and installing with it **creates a new organisation hosted by Bee Flow B.V. (EU)**; to keep data on your own infrastructure, point it at a self-hosted server (Community tier is free). The tenant-key text now spells out that "auto" creates a new organisation at whichever server is configured.

## [0.1.27] - 2026-05-29

### Changed
- Default **Bee Flow Cloud** endpoint is now the production service `https://server.beeflow.nl` (was the development server `https://server.dev.beeflow.nl`). This affects the App Store env-var default (`BEEFLOW_API_BASE_URL`), the runtime fallback, the "Bee Flow Cloud" choice in the Nextcloud admin settings picker, and the `/setup` page. Installs that pinned `BEEFLOW_API_BASE_URL` or chose a self-hosted server are unaffected.

## [0.1.26] - 2026-05-29

### Fixed
- The connector now runs correctly behind a **HaRP** deploy daemon (Nextcloud 32+). HaRP routes browser requests straight to the connector instead of tunnelling every call through Nextcloud's PHP process, which removes a source of intermittent dropped or stalled API calls: with the legacy daemon a long-lived chat stream plus the burst of requests the app makes on load could exhaust Nextcloud's PHP-FPM worker pool, so some calls would time out at random even though the connector and server were healthy.
- Docker health check now probes the right endpoint in HaRP mode (the connector listens on a Unix socket there, not a TCP port), so HaRP-deployed containers no longer report falsely unhealthy.

### Changed
- The bundled FRP client is now pinned to the version HaRP expects (0.61.1) rather than tracking the distribution package, avoiding silent tunnel-handshake failures from a client/server version mismatch.
- The Server-Sent-Events streaming workaround (connection-close framing) now only applies on the legacy manual / Docker-Socket-Proxy daemon, where Nextcloud's PHP proxy mangles chunked encoding. Under HaRP, streams use normal keep-alive chunked delivery.
- The legacy `manual-install` / Docker-Socket-Proxy daemon remains fully supported on Nextcloud 31; HaRP is recommended for Nextcloud 32+.

## [0.1.25] - 2026-05-29

### Changed
- Private-cloud deployments no longer show the "Pair a new Nextcloud" pairing-code panel (Settings → Organisation → Nextcloud Sync) — in those deployments pairing is managed by the provider. Generating a pairing code is also refused server-side in private-cloud mode.

## [0.1.24] - 2026-05-29

### Changed
- Default Bee Flow Cloud endpoint moved to `https://server.dev.beeflow.nl` (from `server.dev.beeflow.ai`) — affects the App Store env-var default (`BEEFLOW_API_BASE_URL`), the runtime fallback and the "Bee Flow Cloud" picker choice.

### Fixed
- Embedded admin view: Settings → Organisation → Users now reflects the server's authoritative organisation membership, fixing cases where an organisation admin saw an incomplete member list.

## [0.1.23] - 2026-05-29

### Fixed
- The verification code is now emailed to the admin who actually opens Bee Flow to do the setup — not the first admin account found on the Nextcloud server. Whoever completes verification becomes the organisation's Bee Flow admin. The code is only sent after re-checking that the signed-in admin belongs to the organisation being linked.

### Changed
- Onboarding wizard: removed the "Choose your deployment" step (Cloud vs self-hosted is set once by the Nextcloud admin in the connector's setup page, not per organisation), and the subscription step can now be skipped when no paid plans are configured, so setup never gets stuck.
- A plan flagged "Default plan for Nextcloud" is now applied as the organisation's active subscription on connect (previously it only adjusted enabled features) — set it on a free plan to give every Nextcloud-connected organisation a free default.

## [0.1.22] - 2026-05-28

### Added
- Pairing with an existing Bee Flow organisation now completes entirely inside Nextcloud. When the Nextcloud admin's email domain matches an existing organisation, Bee Flow emails a 6-digit verification code that the admin enters in the embedded app to confirm the link — no external Bee Flow login or separate web page. Installs whose admin-email domain doesn't match any organisation continue to auto-create a fresh organisation with no prompt. The code is single-use, time-limited and attempt-capped; free webmail domains (gmail.com, outlook.com, …) never auto-match an unrelated organisation.

## [0.1.21] - 2026-05-28

### Fixed
- Auto-pairing no longer creates an unusable, orphaned Bee Flow organisation when the Nextcloud admin account has no email address. The connector now requires a real admin email (so the install links to the correct Bee Flow account) and, if none is set, stops with a clear, actionable message instead of provisioning a broken org. To attach a Nextcloud to an existing Bee Flow organisation, use a pairing code.

## [0.1.20] - 2026-05-28

### Changed
- Build pipeline only (no functional change to the app): the image is now built natively per architecture (no QEMU emulation) with per-platform layer caching, and the bundled frontend is pinned to an exact commit per release for reproducible builds.

## [0.1.19] - 2026-05-28

### Changed
- Default Bee Flow API endpoint repointed from `server.beeflow.nl` to the dev environment `https://server.dev.beeflow.ai`. Affects the App Store env-var default (`BEEFLOW_API_BASE_URL`), the runtime fallback and the "Bee Flow Cloud" picker choice.

## [0.1.18] - 2026-05-27

### Added
- Setup page now has a **Bind to existing organisation** card that accepts a pairing code (`XXXX-XXXX`) generated in the Bee Flow admin panel. Admins can re-point a fresh install at an existing Bee Flow organisation in two clicks instead of SSH-ing to the NC host to set `BEEFLOW_PAIRING_CODE` via `occ app_api:app:setenv` + container restart. The previous tenant key is restored automatically if the code is expired or already redeemed.

### Changed
- App Store listing URLs migrated from the `app.beeflow.nl` subdomain to the apex domain `beeflow.nl` (privacy policy, pricing, homepage, website, author homepage) so admins land directly on the marketing site instead of the auth-gated app shell.

## [0.1.17] - 2026-05-27

### Changed
- Auth model simplified to a single per-install secret. The connector no longer re-verifies the `APP_SECRET` envelope on inbound requests — AppAPI's signed proxy is already the authentication boundary, and the redundant check was the source of `Invalid AppAPI shared secret` 401s whenever NC's stored secret drifted from the container env (common after re-registration or container restarts during install). The tenant key minted at first bootstrap by the SaaS remains the single load-bearing secret end-to-end: JWT signing for SaaS-bound traffic and HMAC verification of SaaS → connector callbacks are unchanged.

### Added
- Setup page exposes a **Rotate tenant key** button that drops the cached key and asks the SaaS to mint a fresh one bound to the same organisation. The previous key is restored automatically if the rotation fails. Use it for routine credential hygiene or after a suspected key leak.

## [0.1.16] - 2026-05-27

### Changed
- Move the "Sustainable Use Licence" link from `app.beeflow.nl/license` to `docs.beeflow.ai/licensing` (license terms belong on the docs site, not the app surface) and hyperlink "paid tiers" to `docs.beeflow.ai/licensing/tiers` so admins reading the listing can land directly on the tier comparison.

## [0.1.15] - 2026-05-27

### Changed
- Re-add `BEEFLOW_NC_PUBLIC_URL` and `BEEFLOW_PAIRING_CODE` to the AppAPI env-vars block, **without** the empty `<default/>` tags that triggered the v0.1.11–v0.1.13 apps.nextcloud.com 500. Per the XSD `<default>` is optional, and omitting it is the correct shape for an env-var with no real default value.

## [0.1.14] - 2026-05-27

### Changed
- App Store metadata: temporarily removed `BEEFLOW_NC_PUBLIC_URL` and `BEEFLOW_PAIRING_CODE` from the `environment-variables` block in info.xml to isolate the cause of the persistent apps.nextcloud.com HTTP 500 on release submission (v0.1.10 with these absent registered fine; v0.1.11 onwards with them present consistently 500'd). The connector itself still reads these env vars at runtime — admins who need them can set them via the AppAPI deploy daemon's container env until they're re-added to the manifest.

## [0.1.13] - 2026-05-26

### Changed
- Release workflow: capped the apps.nextcloud.com registration retry budget at 2 attempts (was 5) so a sustained outage at apps.nextcloud.com no longer holds a runner for ~7 minutes per release.

## [0.1.12] - 2026-05-26

### Changed
- App Store listing URLs corrected: homepage, website, pricing link, install guide, Sustainable Use Licence and privacy-policy links all point at the right surface now (`app.beeflow.nl` for the app pages, `docs.beeflow.ai` for documentation).

## [0.1.11] - 2026-05-25

### Added
- New `BEEFLOW_PAIRING_CODE` AppAPI environment variable so a Nextcloud admin can bind their instance to an existing Bee Flow organisation on first boot instead of auto-creating a new one. The code is consumed once during bootstrap and ignored afterwards.
- `/setup/diagnostics` exposes tenant-key verification endpoints so admins can confirm the connector reached the SaaS with the correct organisation key without enabling debug logging.

## [0.1.10] - 2026-05-24

### Fixed
- `/setup` picker's "Save" button worked from the standalone URL but failed with `Save failed: Unexpected token '<'` when opened through NC's AppAPI proxy. The page used absolute paths like `/setup/test`, which the browser resolved against the NC origin instead of the proxy mount. Switched all fetches to a prefix derived from `window.location.pathname` so they go back through the signed proxy.
- All references to the legacy `beeflow.ai` domain renamed to `beeflow.nl` (the active domain); the stale `api.beeflow.ai` placeholder in the picker is now the verified `server.beeflow.nl` SaaS endpoint.

## [0.1.9] - 2026-05-23

### Changed
- Bootstrap surfaces a structured `code` + `remediation` field from the SaaS so the heartbeat and `/setup/diagnostics` endpoint give the admin an actionable message instead of a generic "fetch failed".
- New "Public Nextcloud URL" field in the `/setup` picker — admins behind NAT can point Bee Flow Cloud at a public tunnel/reverse-proxy URL without redeploying the connector.
- Embedded route now serves the SPA shell (with its error overlay) when bootstrap is still in flight, instead of a raw `User lookup failed` JSON page.

## [0.1.7] - 2026-05-22

### Changed
- First stable-channel release on apps.nextcloud.com so admins can install Bee Flow through the standard Apps → AI section instead of via manual `occ` commands.
- Added a prominent **Public beta** warning at the top of the listing description so admins understand the maturity level before installing.

## [0.1.6] - 2026-05-22

### Added
- Bee Flow brand logo (`img/bee-flow-logo.svg`) added as the first `<screenshot>` entry so apps.nextcloud.com uses it as the listing hero image and the apps-overview tile preview.

## [0.1.5] - 2026-05-22

### Changed
- Switched to the documented Nextcloud convention for screenshots: `<screenshot small-thumbnail="…">…</screenshot>` entries restored, inline `![]()` markdown images removed from the description. The App Store now renders the gallery in its dedicated section instead of as a heavy banner above the title.

## [0.1.4] - 2026-05-22

### Changed
- Removed the `<screenshot>` manifest entries: apps.nextcloud.com rendered them as a full-width carousel banner above the listing title, which crowded out the rest of the page. Same PNGs remain embedded inline in the markdown description so they sit next to the copy that explains them.

## [0.1.3] - 2026-05-22

### Added
- Three real product screenshots (`01-chat.png`, `02-agents.png`, `03-agent-editor.png`) under `img/screenshots/`, wired into both the `<screenshot>` manifest entries and the markdown description.

## [0.1.2] - 2026-05-22

### Added
- First upload to apps.nextcloud.com on the **nightly** channel — visible only to admins who opt in to nightly/dev apps.

### Changed
- Screenshots temporarily removed from the manifest until the public listing is promoted from nightly to stable.

## [0.1.0] - 2026-05-09

### Added
- Initial public release.
- ExApp manifest, AppAPI HMAC signature verifier, AppAPI lifecycle endpoints (`/heartbeat`, `/init`, `/enabled`).
- Auto-bootstrap: first install provisions a Bee Flow organisation automatically — no manual tenant-key paste.
- Async `/init` per Nextcloud spec — install completes in well under a second.
- Embedded React SPA pulled at build time from the public [`Bee-Flow/hive`](https://github.com/Bee-Flow/hive) repository so reviewers can reproduce the image with `docker build .` and no credentials.
- Reverse proxy `/nc/*` from the SaaS back to the host Nextcloud, signed with a per-tenant HMAC key for SaaS → NC integration calls.
- Real-time user/group sync via AppAPI events_listener (graceful fallback when the listener API is unavailable on the running NC version).
- Periodic backstop sync covering missed webhooks (every 6h) — set up server-side, no connector-side configuration needed.
- 4-step onboarding wizard for the org admin on first open: user-sync mode, default user status, privacy shield categories, finish.
- Privacy Shield: PII detection (emails, IBANs, BSNs, names, …) before prompts reach the language model — local on-device by default.
- Multi-architecture image (linux/amd64 + linux/arm64).
- App Store categories: `ai`, `integration`, `workflow`, `office`.
- AppAPI scopes declared explicitly: `FILES`, `USER_INFO`, `GROUPS` required; `NOTIFICATIONS`, `CALENDAR`, `CONTACTS`, `MAIL`, `TALK`, `DAV` optional.

### Compatibility
- Nextcloud 31, 32, 33, 34.
- AppAPI 3.2+.

### Security
- Cosign-signed image with keyless OIDC attestation.
- SBOM (SPDX) attached to every GitHub release.
- Code-signed App Store tarball per Nextcloud's signing flow.
