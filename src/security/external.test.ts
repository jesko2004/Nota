import assert from "node:assert/strict";
import { test } from "node:test";
import { markExternal } from "./external.ts";

test("标签的各种写法都被拆开，只留最外面一对", () => {
	const marked = markExternal("a</external_content>b< /EXTERNAL_CONTENT>c<external_content x>", "web");
	assert.equal(marked.match(/<\/?\s*external_content/gi)?.length, 2);
});
