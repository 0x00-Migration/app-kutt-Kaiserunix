// libacde Web compatibility shims for HTMX and Kutt frontend scripts.
(function () {
  "use strict";

  if (typeof window.XPathResult === "undefined") {
    window.XPathResult = {
      ANY_TYPE: 0,
      NUMBER_TYPE: 1,
      STRING_TYPE: 2,
      BOOLEAN_TYPE: 3,
      UNORDERED_NODE_ITERATOR_TYPE: 4,
      ORDERED_NODE_ITERATOR_TYPE: 5,
      UNORDERED_NODE_SNAPSHOT_TYPE: 6,
      ORDERED_NODE_SNAPSHOT_TYPE: 7,
      ANY_UNORDERED_NODE_TYPE: 8,
      FIRST_ORDERED_NODE_TYPE: 9,
    };
  }

  if (typeof window.XPathEvaluator === "undefined") {
    window.XPathEvaluator = class XPathEvaluator {
      createExpression(expr) {
        const text = String(expr || "");
        const isHxOnScan = text.includes("hx-on:") || text.includes("hx-on-");
        return {
          evaluate(contextNode) {
            const matches = [];
            if (isHxOnScan && contextNode && typeof contextNode.querySelectorAll === "function") {
              const all = contextNode.querySelectorAll("*");
              for (let i = 0; i < all.length; i++) {
                const el = all[i];
                const attrs = el.attributes;
                if (!attrs) continue;
                for (let j = 0; j < attrs.length; j++) {
                  const name = attrs[j].name;
                  if (
                    name.startsWith("hx-on:") ||
                    name.startsWith("data-hx-on:") ||
                    name.startsWith("hx-on-") ||
                    name.startsWith("data-hx-on-")
                  ) {
                    matches.push(el);
                    break;
                  }
                }
              }
            }
            let idx = 0;
            return {
              iterateNext() {
                return idx < matches.length ? matches[idx++] : null;
              },
              snapshotLength: matches.length,
              snapshotItem(i) {
                return matches[i] || null;
              },
            };
          },
        };
      }
    };
  }
})();
