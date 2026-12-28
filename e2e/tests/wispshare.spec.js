// Two people (two separate browser profiles) using WispShare together.
import { test, expect, devices } from "@playwright/test";
import fs from "fs";
import os from "os";
import path from "path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-e2e-"));
function tmpFile(name, content) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, content);
  return file;
}
const uniq = () => Math.random().toString(36).slice(2, 7);

// Editor text without the collaborator name labels CodeMirror draws inline.
async function editorText(page) {
  return page.locator(".cm-content").evaluate((el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll(".cm-ySelectionInfo, .cm-ySelectionCaret, .cm-widgetBuffer").forEach((n) => n.remove());
    return [...copy.querySelectorAll(".cm-line")].map((l) => l.textContent).join("\n");
  });
}

async function typeInEditor(page, text) {
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text, { delay: 5 });
}

const textOf = (page) => expect.poll(() => editorText(page));

test.describe.serial("WispShare", () => {
  let browser, owner, guest, name;
  const errors = [];

  test.beforeAll(async ({ browser: b }) => {
    browser = b;
    owner = await (await browser.newContext({ acceptDownloads: true })).newPage();
    guest = await (await browser.newContext({ acceptDownloads: true })).newPage();
    for (const [who, p] of [["owner", owner], ["guest", guest]]) {
      p.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
    }
    name = `e2e-notes-${uniq()}`;
  });

  test.afterAll(() => {
    expect(errors, "no uncaught page errors").toEqual([]);
  });

  test("create a named room from the home page", async () => {
    await owner.goto("/");
    await owner.getByRole("radio", { name: "Choose a name" }).click();
    await owner.getByLabel("Room name", { exact: true }).fill(name.toUpperCase().replace(/-/g, " "));
    await expect(owner.locator(".field-note")).toContainText("is available");
    await owner.getByRole("button", { name: `Create /room/${name}` }).click();
    await owner.waitForURL(`**/room/${name}`);
    await expect(owner.locator(".room-title h2")).toHaveText(name);
  });

  test("live text both ways, presence and cursors", async () => {
    await typeInEditor(owner, "hello from owner");
    await guest.goto(`/room/${name.toUpperCase()}`);
    await guest.waitForURL(`**/room/${name}`);
    await textOf(guest).toContain("hello from owner");
    await typeInEditor(guest, "\nand hi from guest");
    await textOf(owner).toContain("hi from guest");
    await expect(owner.locator(".pill.presence")).toContainText("2 here");
    await expect(owner.locator(".cm-ySelectionInfo, .cm-ySelectionCaret").first()).toBeAttached();
  });

  test("simultaneous typing merges without losing text", async () => {
    await Promise.all([typeInEditor(owner, " [A1][A2][A3]"), typeInEditor(guest, " [B1][B2][B3]")]);
    await expect
      .poll(async () => {
        const [a, b] = [await editorText(owner), await editorText(guest)];
        return a === b && ["[A1]", "[A2]", "[A3]", "[B1]", "[B2]", "[B3]"].every((t) => a.includes(t));
      })
      .toBe(true);
  });

  test("code mode syncs to everyone", async () => {
    await guest.locator("#language-select").selectOption("python");
    await expect(owner.locator("#language-select")).toHaveValue("python");
    await expect(owner.locator(".cm-lineNumbers")).toBeVisible();
  });

  test("files: picker, paste, drag and drop, blocked types", async () => {
    await owner.locator("input[type=file]").setInputFiles(tmpFile("notes.txt", "these are some notes\nline two\n"));
    await expect(guest.locator(".file-row")).toHaveCount(1);

    await owner.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 40;
      canvas.height = 30;
      canvas.getContext("2d").fillRect(0, 0, 40, 30);
      const blob = await new Promise((r) => canvas.toBlob(r));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], "image.png", { type: "image/png" }));
      document.querySelector(".cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
    });
    await expect(guest.locator(".file-row")).toHaveCount(2);
    await expect(guest.locator(".file-row .file-name").nth(1)).toHaveText(/^pasted-/);

    await guest.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["dropped content"], "dropped.md", { type: "text/markdown" }));
      window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true }));
    });
    await expect(guest.locator(".drop-overlay")).toBeVisible();
    await guest.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["dropped content"], "dropped.md", { type: "text/markdown" }));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await expect(owner.locator(".file-row")).toHaveCount(3);

    await owner.locator("input[type=file]").setInputFiles(tmpFile("setup.exe", "MZ"));
    await expect(owner.locator(".upload-row.failed")).toContainText("can't be shared");
  });

  test("previews, zip and single downloads", async () => {
    await guest.locator(".file-row .file-name", { hasText: "notes.txt" }).click();
    await expect(guest.locator(".preview-text")).toContainText("line two");
    await guest.keyboard.press("Escape");
    await guest.locator(".file-row .file-name", { hasText: "pasted-" }).click();
    await expect.poll(() => guest.locator(".preview-media").evaluate((img) => img.naturalWidth)).toBe(40);
    await guest.keyboard.press("Escape");

    const [zip] = await Promise.all([guest.waitForEvent("download"), guest.getByRole("button", { name: /Download all/ }).click()]);
    expect(zip.suggestedFilename()).toBe(`wispshare-${name}.zip`);
    expect(fs.statSync(await zip.path()).size).toBeGreaterThan(100);

    const row = guest.locator(".file-row", { hasText: "notes.txt" });
    const [single] = await Promise.all([guest.waitForEvent("download"), row.getByRole("button", { name: "Download" }).click()]);
    expect(single.suggestedFilename()).toBe("notes.txt");
    expect(fs.readFileSync(await single.path(), "utf8")).toContain("line two");
  });

  test("delete a file; files persist across reload", async () => {
    await guest.goto(`/room/${name}`);
    await expect(guest.locator(".file-row")).toHaveCount(3);
    const dropped = guest.locator(".file-row", { hasText: "dropped.md" });
    await dropped.getByRole("button", { name: "Delete" }).click();
    await dropped.getByRole("button", { name: "Confirm" }).click();
    await expect(owner.locator(".file-row")).toHaveCount(2);
  });

  test("QR share dialog", async () => {
    await guest.getByRole("button", { name: "Share" }).click();
    await expect.poll(() => guest.locator(".qr-wrap img").evaluate((i) => i.naturalWidth)).toBeGreaterThan(100);
    await guest.keyboard.press("Escape");
  });

  test("passwords: creator only, others locked out until they unlock", async () => {
    await expect(guest.getByRole("button", { name: /Set password/ })).toBeDisabled();
    await owner.getByRole("button", { name: /Set password/ }).click();
    await owner.getByLabel("New password").fill("open-sesame");
    await owner.getByRole("button", { name: "Set", exact: true }).click();
    await expect(guest.getByText("This room now has a password")).toBeVisible();
    await expect(owner.locator(".cm-content")).toBeVisible();

    await guest.getByLabel("Room password").fill("wrong-one");
    await guest.getByRole("button", { name: "Unlock room" }).click();
    await expect(guest.getByText("Incorrect password")).toBeVisible();
    await guest.getByLabel("Room password").fill("open-sesame");
    await guest.getByRole("button", { name: "Unlock room" }).click();
    await textOf(guest).toContain("hi from guest");
  });

  test("expiry change and report", async () => {
    await guest.getByRole("button", { name: /Set expiry/ }).click();
    await guest.getByLabel("Expires after").selectOption("10m");
    await guest.getByRole("button", { name: "Update" }).click();
    await expect(owner.locator(".room-header")).toContainText(/expires in (9|10):\d\d/);

    await guest.getByRole("button", { name: "Report" }).click();
    await guest.getByRole("button", { name: "Send report" }).click();
    await expect(guest.getByText("Report sent")).toBeVisible();
    await guest.keyboard.press("Escape");
  });

  test("end-to-end encrypted room", async () => {
    await owner.goto("/");
    await owner.locator(".option", { hasText: "End-to-end encrypt" }).click();
    await owner.getByRole("button", { name: "Create room" }).click();
    await owner.waitForURL(/\/room\/[a-z2-9]{6}#key=/);
    const link = owner.url();
    const id = link.split("/room/")[1].split("#")[0];
    const secret = `top secret ${uniq()}`;
    await typeInEditor(owner, secret);
    await owner.locator("input[type=file]").setInputFiles(tmpFile("secret-plan.txt", "the secret plan"));
    await expect(owner.locator(".file-row")).toHaveCount(1);

    await guest.goto(link);
    await textOf(guest).toContain(secret);
    await expect(guest.locator(".file-row .file-name")).toHaveText("secret-plan.txt");
    const [dl] = await Promise.all([guest.waitForEvent("download"), guest.locator(".file-row").getByRole("button", { name: "Download" }).click()]);
    expect(fs.readFileSync(await dl.path(), "utf8")).toBe("the secret plan");
    expect(dl.suggestedFilename()).toBe("secret-plan.txt");

    const noKey = await (await browser.newContext()).newPage();
    await noKey.goto(`/room/${id}`);
    await expect(noKey.getByText("This room is end-to-end encrypted")).toBeVisible();
    await noKey.getByLabel("Share link or key").fill(link);
    await noKey.getByRole("button", { name: "Open room" }).click();
    await textOf(noKey).toContain(secret);

    const wrongKey = await (await browser.newContext()).newPage();
    await wrongKey.goto(link.replace(/#key=.*/, "#key=" + "A".repeat(43)));
    await expect(wrongKey.getByText("That key doesn't open this room")).toBeVisible();
  });

  test("burn after reading and creator delete", async () => {
    await owner.goto("/");
    await owner.locator(".option", { hasText: "Burn after reading" }).click();
    await owner.getByRole("button", { name: "Create room" }).click();
    await owner.waitForURL(/\/room\/[a-z2-9]{6}$/);
    await expect(owner.getByText("Burn after reading is on")).toBeVisible();
    await guest.goto(owner.url());
    await expect(owner.getByText("It self-destructs in")).toBeVisible();

    await owner.getByRole("button", { name: /Delete room/ }).click();
    await owner.locator(".modal-box").getByRole("button", { name: "Delete room" }).click();
    await owner.waitForURL(/\/$/);
    await expect(guest.getByText("The person who created this room deleted it")).toBeVisible();
  });

  test("missing room offers to create it", async () => {
    await guest.goto(`/room/nothing-here-${uniq()}`);
    await expect(guest.getByText("This room doesn't exist")).toBeVisible();
    await guest.getByRole("link", { name: /^Create/ }).click();
    await expect(guest.getByLabel("Room name", { exact: true })).toHaveValue(/^nothing-here-/);
  });

  test("works on a phone without sideways scrolling", async () => {
    const phone = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
    await phone.goto(`/room/${name}`);
    await phone.getByLabel("Room password").fill("open-sesame");
    await phone.getByRole("button", { name: "Unlock room" }).click();
    await expect(phone.locator(".cm-content")).toBeVisible();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
});
