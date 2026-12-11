import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { DEVICE_PREFERENCES_KEY, updateDevicePreferences, useDevicePreferences } from "@/hooks/useDevicePreferences";

describe("device preferences", () => {
  beforeEach(() => localStorage.clear());

  it("defaults to link previews on and double-click doing nothing", () => {
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current).toEqual({ linkPreview: true, doubleClickAction: "none" });
  });

  it("reads saved values and ignores malformed ones", () => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ linkPreview: false, doubleClickEdit: "yes" }));
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current).toEqual({ linkPreview: false, doubleClickAction: "none" });
  });

  it.each([
    [{ doubleClickEdit: true }, "edit"],
    [{ doubleClickEdit: false }, "none"],
    [{}, "none"],
    [{ doubleClickAction: "open" }, "open"],
    [{ doubleClickAction: "none", doubleClickEdit: true }, "none"],
    [{ doubleClickAction: "bogus", doubleClickEdit: true }, "edit"],
  ])("maps stored %j to double-click %s", (stored, expected) => {
    localStorage.setItem(DEVICE_PREFERENCES_KEY, JSON.stringify({ linkPreview: true, ...stored }));
    const { result } = renderHook(() => useDevicePreferences());
    expect(result.current.doubleClickAction).toBe(expected);
  });

  it("persists updates and shares them with every reader", () => {
    const first = renderHook(() => useDevicePreferences());
    const second = renderHook(() => useDevicePreferences());
    act(() => updateDevicePreferences({ doubleClickAction: "edit" }));
    expect(first.result.current).toEqual({ linkPreview: true, doubleClickAction: "edit" });
    expect(second.result.current).toEqual({ linkPreview: true, doubleClickAction: "edit" });
    expect(JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? "null")).toEqual({
      linkPreview: true,
      doubleClickAction: "edit",
      doubleClickEdit: true,
    });

    act(() => updateDevicePreferences({ doubleClickAction: "open" }));
    expect(second.result.current.doubleClickAction).toBe("open");
    expect(JSON.parse(localStorage.getItem(DEVICE_PREFERENCES_KEY) ?? "null")).toEqual({
      linkPreview: true,
      doubleClickAction: "open",
      doubleClickEdit: false,
    });
  });
});
