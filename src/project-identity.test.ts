import { readFileSync } from "node:fs";
import { nip19 } from "nostr-tools";
import { expect, it } from "vitest";

const npub = "npub1vastg0edsr4jl4aajj3t6z7v3wm8z607erc3nwzpj5spt4y3jnhq4zd6g3";

it("maps the vastgoed NIP-05 name to the project key linked throughout the site", () => {
  const record = JSON.parse(readFileSync(".well-known/nostr.json", "utf8"));
  expect(record.names).toEqual({ vastgoed: nip19.decode(npub).data });
  for (const file of [
    "src/contact.ts",
    "contact.hbs",
    "partials/site-footer.hbs",
    "index.html",
  ]) {
    expect(readFileSync(file, "utf8")).toContain(
      `href="https://primal.net/p/${npub}"`,
    );
  }
});
