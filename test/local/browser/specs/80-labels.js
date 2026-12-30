// Every form field has a name a screen reader can say.
const { withApp, assert } = require("../harness");

const PASSWORD = "local-test-password";
const unnamed = (h) => h.page.evaluate(() => [...document.querySelectorAll("input,select,textarea")]
  .filter((e) => !e.getAttribute("aria-label")?.trim() && !e.labels?.length).map((e) => e.outerHTML.slice(0, 80)));

module.exports = [
  withApp("new agent: Next says which fields are missing", async (h) => {
    const key = await h.server.signUp("next@example.test", PASSWORD);
    await h.goto("/app");
    await h.page.getByPlaceholder(/^aivil_x/).fill(key);
    await h.page.getByPlaceholder(/^aivil_x/).press("Enter");
    await h.page.getByRole("button", { name: /My Agents/ }).click();
    await h.page.getByRole("button", { name: /NEW AGENT/ }).first().click();
    await h.page.getByRole("textbox", { name: "AGENT NAME" }).fill("Test agent");
    await h.page.getByRole("button", { name: /NEXT/ }).click();
    await h.page.getByText("Fill in: Agent role, Owner / company").waitFor();
    await h.page.getByRole("textbox", { name: "AGENT ROLE" }).fill("Tester");
    await h.page.getByRole("textbox", { name: "OWNER / COMPANY" }).fill("Test");
    await h.page.getByRole("button", { name: /NEXT/ }).click();
    await h.page.getByText("ENFORCEMENT MODE", { exact: true }).waitFor();
  }),

  withApp("labels: public pages and sign-in forms", async (h) => {
    for (const where of ["/", "/signup", "/signup#register", "/app#signin"]) {
      await h.goto(where);
      await h.page.locator("input").first().waitFor();
      assert.deepEqual(await unnamed(h), [], where);
    }
  }),

  withApp("labels: dashboard dialogs", async (h) => {
    const key = await h.server.signUp("dev@example.test", PASSWORD);
    await h.server.newAgent(key, { name: "Agent" });
    await h.goto("/app");
    await h.page.getByPlaceholder(/^aivil_x/).fill(key);
    await h.page.getByPlaceholder(/^aivil_x/).press("Enter");
    await h.page.getByRole("button", { name: /My Agents/ }).click();
    for (const opener of [/NEW AGENT/, /^KEYS$/, /EDIT POLICY/]) {
      await h.page.getByRole("button", { name: opener }).first().click();
      await h.page.locator("input,textarea,select").first().waitFor();
      assert.deepEqual(await unnamed(h), [], String(opener));
      await h.page.getByRole("button", { name: /CANCEL|CLOSE|DONE|✕|×/ }).first().click();
    }
  }),
];
