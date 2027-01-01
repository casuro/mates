// Where a phone may find this Mac: what the QR code names, the likeliest first. No Electron here.

/** Networks of this Mac's own, to its virtual machines, its phone and the Macs near it: no phone on the Wi-Fi is in one. */
const OWN = /^(lo|bridge|vmnet|vmenet|vnic|vboxnet|docker|veth|awdl|llw|anpi|ap)\d*/;
const MOST = 8; // as many as `readInvite` takes
const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

const parts = (address) => address.split(".").map(Number);
const isPrivate = (address) => { const [a, b] = parts(address); return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); };
/** 100.64.0.0/10, which Tailscale gives its computers. */
const isTailscale = (address) => { const [a, b] = parts(address); return a === 100 && b >= 64 && b <= 127; };

/**
 * `local`: what this Mac is called on its network, without ".local", or null. `interfaces`: os.networkInterfaces(). The name comes first, since it
 * holds when the router gives out another address. A private address of a "utun", as another VPN has, is left out: it leads elsewhere.
 */
function hostsOf(local, interfaces) {
  const all = Object.entries(interfaces).filter(([name]) => !OWN.test(name)).flatMap(([name, list]) => (list ?? []).filter((i) => !i.internal && (i.family === "IPv4" || i.family === 4)).map((i) => ({ name, address: i.address })));
  const near = all.filter((i) => isPrivate(i.address) && !/^(utun|ipsec|ppp|tun|tap)/.test(i.name)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })), far = all.filter((i) => isTailscale(i.address)).slice(0, 2);
  const name = local && NAME.test(local) ? [`${local}.local`] : [];
  return [...new Set([...name, ...near.map((i) => i.address).slice(0, MOST - name.length - far.length), ...far.map((i) => i.address)])];
}

module.exports = { hostsOf };
