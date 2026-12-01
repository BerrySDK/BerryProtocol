import assert from "node:assert/strict";
import { describe, it } from "node:test";
// Patched vendor module: the internal retry path relays without additionalNodes,
// so the biz node must be derived from the message content itself.
import { berryInteractiveBizNode } from "../vendor/lib/Socket/messages-send.js";

const kind = (message: unknown) => {
  const node = berryInteractiveBizNode(message) as { tag: string; content: Array<{ tag: string }> } | undefined;
  return node ? `${node.tag}/${node.content[0].tag}` : undefined;
};

describe("berryInteractiveBizNode (retry-safe biz node)", () => {
  it("covers native-flow buttons, carousels, lists and legacy buttons, wrapped or not", () => {
    assert.equal(kind({ interactiveMessage: { nativeFlowMessage: { buttons: [] } } }), "biz/interactive");
    assert.equal(kind({ viewOnceMessage: { message: { interactiveMessage: { nativeFlowMessage: {} } } } }), "biz/interactive");
    assert.equal(kind({ viewOnceMessage: { message: { interactiveMessage: { carouselMessage: { cards: [] } } } } }), "biz/interactive");
    assert.equal(kind({ buttonsMessage: { contentText: "x" } }), "biz/interactive");
    assert.equal(kind({ listMessage: { title: "x" } }), "biz/list");
  });

  it("leaves regular messages alone", () => {
    assert.equal(kind({ conversation: "oi" }), undefined);
    assert.equal(kind({ imageMessage: {} }), undefined);
    assert.equal(kind(undefined), undefined);
  });
});
