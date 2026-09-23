/* The config modal shipped once as a bare <div> with only a .modal-footer.
   It bound correctly and saved correctly -- and rendered as a stack of
   full-width label bands in the real SOAR shell, because without .modal-body
   the platform's form styles never reach the rows. Nothing in the suite
   noticed: every other test drives the CONTROLLER. These assert the structural
   contract the shell relies on. */
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(
  path.join(__dirname, "..", "widget", "edit.html"), "utf8");

describe("edit.html modal contract", () => {
  it("is a form that submits to save()", () => {
    expect(html).toMatch(/<form[^>]+data-ng-submit="save\(\)"/);
  });

  it.each(["modal-header", "modal-body", "modal-footer"])(
    "carries its own .%s", (cls) => {
      expect(html).toContain(`class="${cls}"`);
    });

  it("puts every form-group inside the modal body, not loose in the shell", () => {
    const body = html.slice(html.indexOf('class="modal-body"'),
                            html.indexOf('class="modal-footer"'));
    const inBody = (body.match(/class="form-group"/g) || []).length;
    const total  = (html.match(/class="form-group"/g) || []).length;
    expect(total).toBeGreaterThan(0);
    expect(inBody).toBe(total);
  });

  it("labels every field with .control-label", () => {
    const labels = html.match(/<label[^>]*>/g) || [];
    const plain  = labels.filter((l) => !/control-label/.test(l)
                                     && !/rr-cfg-(trend|groups|newtab|tags|auto)/.test(l));
    expect(plain).toEqual([]);   // checkbox labels wrap their input; the rest must be control-label
  });

  it("gives the user a way out of the modal", () => {
    expect(html).toMatch(/data-ng-click="cancel\(\)"/);
    expect(html).toContain('data-testid="cfg-save"');
  });

  it("binds through config.* so the modal's child scope cannot shadow it", () => {
    const models = html.match(/data-ng-model="([^"]+)"/g) || [];
    expect(models.length).toBeGreaterThan(0);
    models.forEach((m) => expect(m).toMatch(/data-ng-model="config\./));
  });

  it("ships no binding the controller never sets", () => {
    const ctrl = fs.readFileSync(
      path.join(__dirname, "..", "widget", "edit.controller.js"), "utf8");
    const refs = new Set();
    (html.match(/data-ng-(if|show|hide)="([a-zA-Z0-9_.]+)"/g) || [])
      .forEach((r) => refs.add(r.replace(/.*="/, "").replace(/".*/, "").split(".")[0]));
    refs.forEach((r) => expect(ctrl).toContain(r));
  });
});
