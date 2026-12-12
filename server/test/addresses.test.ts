// Where others reach this server (addresses.ts): About.urls from the network interfaces, the listen address and the OS.
import type os from "node:os";
import { describe, expect, it } from "vitest";
import { lanHosts, platformOf, serverPort, serverUrls } from "../src/addresses.ts";

const nic = (address: string, o: Partial<os.NetworkInterfaceInfo> = {}) =>
  ({ address, family: "IPv4", internal: false, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: null, ...o }) as os.NetworkInterfaceInfo;
const IFACES = {
  lo: [nic("127.0.0.1", { internal: true })],
  en0: [nic("192.168.1.20"), nic("fe80::1", { family: "IPv6" })],
  utun3: [nic("100.64.0.7")], // a VPN
  eth9: [nic("169.254.10.2")], // link-local: no DHCP answer, nobody reaches it
  dup: [nic("192.168.1.20")],
};

describe("lanHosts / serverUrls", () => {
  it("every interface: non-internal IPv4 only, no link-local, no duplicates", () => {
    expect(lanHosts("0.0.0.0", IFACES)).toEqual(["192.168.1.20", "100.64.0.7"]);
    expect(lanHosts("::", IFACES)).toEqual(["192.168.1.20", "100.64.0.7"]);
  });
  it("one address: that one; a loopback one: none", () => {
    expect(lanHosts("192.168.1.20", IFACES)).toEqual(["192.168.1.20"]);
    expect(lanHosts("fd00::5", IFACES)).toEqual(["[fd00::5]"]);
    expect(lanHosts("127.0.0.1", IFACES)).toEqual([]);
    expect(lanHosts("localhost", IFACES)).toEqual([]);
  });
  it("http://<ip>:<port>, plus <name>.local on macOS when listening everywhere", () => {
    const base = { host: "0.0.0.0", port: 4281, ifaces: IFACES, localName: "studio" };
    expect(serverUrls({ ...base, platform: "windows" })).toEqual(["http://192.168.1.20:4281", "http://100.64.0.7:4281"]);
    expect(serverUrls({ ...base, platform: "macos" })).toEqual(["http://192.168.1.20:4281", "http://100.64.0.7:4281", "http://studio.local:4281"]);
    expect(serverUrls({ ...base, platform: "macos", localName: null })).toHaveLength(2);
    expect(serverUrls({ ...base, platform: "macos", host: "127.0.0.1" })).toEqual([]);
  });
  it("platform names and the port", () => {
    expect([platformOf("win32"), platformOf("darwin"), platformOf("linux"), platformOf("freebsd")]).toEqual(["windows", "macos", "linux", "linux"]);
    expect(serverPort({})).toBe(4280);
    expect(serverPort({ PORT: "4281" })).toBe(4281);
  });
});
