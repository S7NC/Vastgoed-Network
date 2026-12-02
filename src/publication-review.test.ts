import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import {
  renderPublicationReview,
  reviewMarkup,
  type PublicationReviewOptions,
} from "./publication-review";

const options: PublicationReviewOptions = {
  tags: [],
  content: "Publisher's literal description",
  pubkey: "",
  pending: false,
  photoCount: 0,
  initial: true,
};
const render = (overrides: Partial<PublicationReviewOptions> = {}) =>
  reviewMarkup({ ...options, ...overrides });

describe("public publication review", () => {
  it("renders an accessible region, native details, and a non-submitting edit hook", () => {
    const markup = render();
    expect(markup).toContain('aria-labelledby="publication-review-title"');
    expect(markup).toContain(
      '<h3 id="publication-review-title">Review public listing</h3>',
    );
    expect(markup).toContain(
      '<button type="button" data-review-edit>Edit details</button>',
    );
    expect(markup).toContain("<details><summary>");
    expect(markup).toContain("Not selected yet");
    expect(markup).not.toContain("<dt>Price</dt>");
    expect(markup).not.toContain("<dt>Country</dt>");
  });

  it("escapes literal title, location, content, summaries, facts and unknown recurrence", () => {
    const attack = `<img src=x onerror="alert('x')"> &`;
    const markup = render({
      content: attack,
      tags: [
        ["title", attack],
        ["location", attack],
        ["summary", attack],
        ["vastgoed", "subtype", attack],
        ["vastgoed", "zoning", attack],
        ["price", attack, attack, attack],
      ],
    });
    expect(markup).not.toContain("<img");
    expect(markup).not.toContain(attack);
    expect(markup).toContain(
      "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt; &amp;",
    );
    expect(markup).toContain("data-user-content");
  });

  it("shows exact encoded prices without rounding, conversion or currency defaults", () => {
    const amount = "900719925474099312345.123456789012345678";
    expect(render({ tags: [["price", amount, "BTC", "month"]] })).toContain(
      `${amount} BTC</span> <span>Per month`,
    );
    expect(
      render({
        tags: [
          ["price", "0.00000001"],
          ["currency", "USD"],
          ["frequency", "year"],
        ],
      }),
    ).toContain("0.00000001 USD</span> <span>Per year");
    expect(render({ tags: [["price", "42"]] })).not.toContain("EUR");
    expect(
      render({
        tags: [
          ["price", "42", "CHF", "day"],
          ["currency", "USD"],
        ],
      }),
    ).toContain("42 CHF");
  });

  it("shows public address and full precision coordinates regardless of privacy hints", () => {
    const facts = {
      category: "residential",
      subtype: "house",
      country: "NL",
      street: "Exact Street",
      house_number: "12",
      unit: "B",
      postal_code: "1234 AB",
      municipality: "Amsterdam",
      latitude: "52.123456789012345",
      longitude: "4.987654321098765",
      full_address_public: "false",
    };
    const markup = render({
      tags: Object.entries(facts).map(([key, value]) => [
        "vastgoed",
        key,
        value,
      ]),
    });
    for (const value of Object.values(facts))
      expect(markup).toContain(`>${value}</span>`);
    expect(markup).toContain(
      "Your address and confirmed map location will be public.",
    );
    expect(markup).toContain(
      "Publishing makes the listing public immediately. Selected photos are added after publication is acknowledged.",
    );
  });

  it("prefers canonical facts, preserves repeats and empty answers, and supports legacy facts", () => {
    const markup = render({
      tags: [
        ["property_type", "old type"],
        ["vastgoed", "subtype", "literal_custom-type"],
        ["country", "BE"],
        ["vastgoed", "country", ""],
        ["street", "Legacy Street"],
        ["latitude", "51.00000001"],
        ["longitude", "4.00000001"],
        ["area", "100.001"],
        ["vastgoed", "utilities_included", "one"],
        ["vastgoed", "utilities_included", "two"],
      ],
    });
    expect(markup).toContain("literal_custom-type");
    expect(markup).not.toContain("old type");
    expect(markup).not.toContain(">BE</span>");
    for (const value of [
      "Legacy Street",
      "51.00000001",
      "4.00000001",
      "100.001",
      "one",
      "two",
    ])
      expect(markup).toContain(`>${value}</span>`);
  });

  it("counts encoded existing images separately from selected, not-yet-included files", () => {
    const markup = render({
      initial: false,
      photoCount: 3,
      tags: [
        ["image", "https://example.com/a.jpg", "800x600"],
        ["image", "https://example.com/a.jpg"],
        ["image", ""],
      ],
    });
    expect(markup).toContain("Review public update");
    expect(markup).toContain(
      "Images included in this version</dt><dd data-user-content>2</dd>",
    );
    expect(markup).toContain(
      "Selected local photos (not yet included)</dt><dd data-user-content>3</dd>",
    );
    expect(markup).not.toContain("https://example.com");
  });

  it("identifies retry snapshots explicitly and does not read form or signer state", () => {
    const tags = [["title", "Exact signed title"]];
    const snapshot = JSON.stringify(tags);
    const markup = render({ pending: true, tags });
    expect(markup).toContain("Retry the exact signed version.");
    expect(markup).toContain("not unsaved form changes.");
    expect(markup).toContain("Exact signed title");
    expect(JSON.stringify(tags)).toBe(snapshot);
    expect(render()).not.toContain("Retry the exact signed version.");
  });

  it("shows only a shortened npub for valid public keys and rejects secret-like input", () => {
    const pubkey = "ab".repeat(32);
    const npub = nip19.npubEncode(pubkey);
    expect(render({ pubkey })).toContain(
      `${npub.slice(0, 12)}...${npub.slice(-8)}`,
    );
    const secretLike = "nsec1mustneverappear";
    const markup = render({ pubkey: secretLike });
    expect(markup).toContain("Not selected yet");
    expect(markup).not.toContain(secretLike);
  });

  it("mounts exactly the pure markup without requiring a DOM test framework", () => {
    const root = { innerHTML: "" } as HTMLElement;
    renderPublicationReview(root, options);
    expect(root.innerHTML).toBe(reviewMarkup(options));
  });
});
