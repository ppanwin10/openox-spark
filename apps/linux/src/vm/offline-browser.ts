/**
 * Decision 0116 (shared with the capture browser, decision 0113 §5): how a Host browser that runs a page's script is started so that nothing the page does reaches the network. A request the page makes is refused by the
 * context's own routing; these hold what the routing cannot see, the connections the browser opens by itself (a navigation, a window, a frame, a form, a preconnect, a prerender, a ping, a beacon, WebRTC):
 * TCP goes to a proxy that is not there, loopback and the local network included; WebRTC sends no UDP of its own; and no host name is looked up (a name a page puts in a WebRTC server is resolved by the browser outside
 * the proxy and the routing, which would carry data out in the name). The Host's own interactive browser (browser/manager.ts) holds the first two the same way. The browser being offline is a further layer for some of this.
 */
export const offlineLaunch = () => ({
  proxy: { server: "http://127.0.0.1:1", bypass: "<-loopback>" },
  args: ["--webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
