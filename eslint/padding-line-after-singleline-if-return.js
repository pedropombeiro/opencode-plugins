function isReturnConsequent(node) {
  if (node.type === 'ReturnStatement') return true;

  if (node.type === 'BlockStatement' && node.body.length === 1) {
    return node.body[0].type === 'ReturnStatement';
  }

  return false;
}

function isSingleLine(node) {
  return node.loc.start.line === node.loc.end.line;
}

function isSingleLineReturnIf(node) {
  return (
    node.type === 'IfStatement' &&
    node.alternate === null &&
    isSingleLine(node) &&
    isReturnConsequent(node.consequent)
  );
}

// Braceless multi-line `if (...)\n  return ...;` is not matched by
// @stylistic/padding-line-between-statements's `multiline-block-like` selector
// because it does not end with a closing brace.
function isMultiLineBracelessReturnIf(node) {
  return (
    node.type === 'IfStatement' &&
    node.alternate === null &&
    !isSingleLine(node) &&
    node.consequent.type === 'ReturnStatement'
  );
}

function hasBlankLineBetween(sequence) {
  for (let i = 1; i < sequence.length; i += 1) {
    if (sequence[i].loc.start.line - sequence[i - 1].loc.end.line >= 2) return true;
  }

  return false;
}

export const paddingLineAfterSinglelineIfReturn = {
  meta: {
    type: 'layout',
    docs: {
      description: 'Require a blank line after a single-line if statement that returns',
    },
    fixable: 'whitespace',
    schema: [],
    messages: {
      expected: 'Expected blank line after `if` statement that returns.',
    },
  },
  create(context) {
    const { sourceCode } = context;

    function checkStatements(statements) {
      for (let i = 0; i < statements.length - 1; i += 1) {
        const current = statements[i];
        const next = statements[i + 1];

        const singleLineGuard = isSingleLineReturnIf(current);
        const multiLineBracelessGuard = isMultiLineBracelessReturnIf(current);

        if (!singleLineGuard && !multiLineBracelessGuard) continue;

        if (singleLineGuard && isSingleLineReturnIf(next)) continue;

        const prevLast = sourceCode.getLastToken(current);
        const nextFirst = sourceCode.getFirstToken(next);

        if (!prevLast || !nextFirst) continue;

        const between = sourceCode.getTokensBetween(current, next, { includeComments: true });
        const sequence = [prevLast, ...between, nextFirst];

        if (hasBlankLineBetween(sequence)) continue;

        let anchorIndex = 0;

        while (
          anchorIndex + 1 < sequence.length - 1 &&
          sequence[anchorIndex + 1].loc.start.line === sequence[anchorIndex].loc.end.line
        ) {
          anchorIndex += 1;
        }

        const anchor = sequence[anchorIndex];
        const following = sequence[anchorIndex + 1];
        const insertion = following.loc.start.line === anchor.loc.end.line ? '\n\n' : '\n';

        context.report({
          node: next,
          messageId: 'expected',
          fix(fixer) {
            return fixer.insertTextAfter(anchor, insertion);
          },
        });
      }
    }

    return {
      BlockStatement(node) {
        checkStatements(node.body);
      },
      Program(node) {
        checkStatements(node.body);
      },
      SwitchCase(node) {
        checkStatements(node.consequent);
      },
    };
  },
};
