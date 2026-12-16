import { describe, expect, test } from "bun:test";
import { appIdToObjectPath, parseAppId } from "../src/actions.ts";
import { desktopEntry, err, InvalidAppId } from "../src/index.ts";
import { thrown, unwrap } from "./result-assertions.ts";

test("app IDs are parsed, and their object path maps . to / and - to _ (Section 4.1)", () => {
  const path = (appId: string) => appIdToObjectPath(unwrap(parseAppId(appId)));
  expect(path("org.example.Mail")).toBe("/org/example/Mail");
  expect(path("org.example.my-app")).toBe("/org/example/my_app");
  expect(parseAppId("firefox")).toEqual(err(new InvalidAppId("firefox")));
});

describe("desktopEntry", () => {
  test("declares the provider interface first and escapes values", () => {
    expect(
      desktopEntry({
        appId: "org.example.Mail",
        name: "Mail\nApp",
        exec: ["mail", "%u"],
        icon: "mail",
        comment: "Read\\write",
        noDisplay: true,
        dbusActivatable: true,
        implements: ["org.freedesktop.Application", "nz.blair.VerbsProvider1"],
      }),
    ).toEqual(
      [
        "[Desktop Entry]",
        "Type=Application",
        "Name=Mail\\nApp",
        "Exec=mail %u",
        "Icon=mail",
        "Comment=Read\\\\write",
        "NoDisplay=true",
        "DBusActivatable=true",
        "Implements=nz.blair.VerbsProvider1;org.freedesktop.Application;",
        "",
      ].join("\n"),
    );
  });

  test("quotes Exec arguments that need it and keeps field codes", () => {
    const entry = desktopEntry({
      appId: "org.example.Mail",
      name: "Mail",
      exec: ["/opt/my apps/mail", 'say "$HOME"', "50%", "%U"],
    });
    expect(entry).toContain(
      'Exec="/opt/my apps/mail" "say \\\\"\\\\$HOME\\\\"" 50%% %U\n',
    );
  });

  test("refuses app IDs that are not bus names", () => {
    for (const appId of ["firefox", "org.example.2048", ":1.4", "", "a..b"]) {
      const error = thrown(() =>
        desktopEntry({ appId, name: "x", exec: ["x"] }),
      );
      expect(error).toBeInstanceOf(InvalidAppId);
      expect(error).toMatchObject({ appId });
    }
  });
});
