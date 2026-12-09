import type { HostPageViewSupport } from "@traycer-clients/shared/platform/host-page-view";
import type { LoopbackAddress } from "@traycer/protocol/host/loopback-tunnel";
import { describe, expect, it } from "vitest";
import { isOpenableLoopbackPage, loopbackAddressOf } from "../loopback-page";

const WITH_SUBDOMAINS: HostPageViewSupport = { localhostSubdomains: true };
const WITHOUT_SUBDOMAINS: HostPageViewSupport = { localhostSubdomains: false };

describe("loopbackAddressOf", () => {
  it("maps loopback host names and rejects everything else", () => {
    const rows: Array<{
      readonly host: string;
      readonly address: LoopbackAddress | null;
    }> = [
      { host: "localhost", address: "localhost" },
      { host: "LocalHost", address: "localhost" },
      { host: "app.localhost", address: "localhost" },
      { host: "APP.LocalHost", address: "localhost" },
      { host: "127.0.0.1", address: "127.0.0.1" },
      { host: "[::1]", address: "::1" },
      { host: "0.0.0.0", address: "127.0.0.1" },
      { host: "[::]", address: "::1" },
      { host: "0.0.0.1", address: null },
      { host: "::", address: null },
      { host: "example.com", address: null },
      { host: "127.0.0.2", address: null },
      { host: "localhost.example", address: null },
      { host: "::1", address: null },
    ];

    expect(rows.map((row) => loopbackAddressOf(row.host))).toEqual(
      rows.map((row) => row.address),
    );
  });
});

describe("isOpenableLoopbackPage", () => {
  it("accepts an http loopback page the device's support can open", () => {
    const rows: Array<{
      readonly url: string;
      readonly support: HostPageViewSupport;
      readonly openable: boolean;
    }> = [
      {
        url: "http://localhost:5173/a",
        support: WITH_SUBDOMAINS,
        openable: true,
      },
      {
        url: "http://localhost:5173/a",
        support: WITHOUT_SUBDOMAINS,
        openable: true,
      },
      { url: "http://LocalHost/", support: WITHOUT_SUBDOMAINS, openable: true },
      {
        url: "http://app.localhost/path",
        support: WITH_SUBDOMAINS,
        openable: true,
      },
      {
        url: "http://app.localhost/path",
        support: WITHOUT_SUBDOMAINS,
        openable: false,
      },
      {
        url: "http://APP.LocalHost/",
        support: WITHOUT_SUBDOMAINS,
        openable: false,
      },
      {
        url: "http://127.0.0.1:5173/",
        support: WITHOUT_SUBDOMAINS,
        openable: true,
      },
      {
        url: "http://[::1]:5173/",
        support: WITHOUT_SUBDOMAINS,
        openable: true,
      },
      {
        url: "http://0.0.0.0:8000/",
        support: WITHOUT_SUBDOMAINS,
        openable: true,
      },
      { url: "http://[::]:8000/", support: WITHOUT_SUBDOMAINS, openable: true },
      { url: "https://0.0.0.0/", support: WITH_SUBDOMAINS, openable: false },
      { url: "http://example.com/", support: WITH_SUBDOMAINS, openable: false },
      { url: "http://127.0.0.2/", support: WITH_SUBDOMAINS, openable: false },
      {
        url: "http://localhost.example/",
        support: WITH_SUBDOMAINS,
        openable: false,
      },
      { url: "https://localhost/", support: WITH_SUBDOMAINS, openable: false },
      {
        url: "https://app.localhost/",
        support: WITH_SUBDOMAINS,
        openable: false,
      },
      { url: "not a url", support: WITH_SUBDOMAINS, openable: false },
      { url: "", support: WITH_SUBDOMAINS, openable: false },
    ];

    expect(
      rows.map((row) => isOpenableLoopbackPage(row.url, row.support)),
    ).toEqual(rows.map((row) => row.openable));
  });
});
