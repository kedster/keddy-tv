# ynoTV LAN viewer

A standalone browser guide and player for phones, tablets, and computers on the host's physical home LAN. The desktop player continues to use its existing Tauri/mpv application.

## Run

From this folder run npm ci, then npm start. Node.js 20 or later is required.

Open http://127.0.0.1:11471/ on the host. Enter a public M3U playlist URL and optionally an uncompressed XMLTV guide URL in Sources. Settings are stored in the Windows user's private LocalAppData folder under ynoTV/lan, outside the repository. Providers using query-string credentials are supported. Gated sources requiring custom request headers need additional integration.

Other devices open http://HOST-LAN-IP:11471/. The host page offers source setup. Devices on the physical Ethernet or Wi-Fi subnets receive the guide and independent playback. The server restricts access to those subnets and loopback.

The service proxies provider streams using opaque local URLs and rewrites HLS playlists, segments, and keys. Browser playback supports HLS and MPEG-TS URLs ending in .ts with the codecs supported by the viewer device. DRM-protected channels, provider concurrency limits, and unsupported codecs may require another player or transcoding. Transcoding is outside this service's current playback path.

## Windows startup

Run install-windows.ps1 with administrator approval to install the ynoTV LAN sign-in task and a Windows firewall rule restricted to local-subnet traffic on physical adapters. The task runs with normal user permissions and retries if the process exits. Re-run setup when adding another physical network adapter.

Keep the PC awake and signed in while hosting. Port 11471 is the LAN viewer. Source administration requires loopback access and a same-origin request.

## Check

Run npm test. GET /healthz reports service readiness, channel count, guide update time, and source errors. KedsterMCP uses this endpoint for its IPTV tab. Refresh the guide on demand from the host or wait for the four-hour refresh.

A running service with zero channels means the provider sources still need configuration.
