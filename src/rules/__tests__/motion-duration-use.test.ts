/**
 * Copyright IBM Corp. 2026
 *
 * This source code is licensed under the Apache-2.0 license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import stylelint from 'stylelint';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const configPath = join(__dirname, '../../../dist/index.js');

describe('motion-duration-use rule', () => {
  it('should report error for hard-coded duration values', async () => {
    const result = await stylelint.lint({
      code: '.test { transition-duration: 300ms; }',
      config: {
        plugins: [configPath],
        rules: {
          'carbon/motion-duration-use': true,
        },
      },
    });

    assert.strictEqual(result.errored, true);
    assert.ok(result.results[0].warnings.length > 0);
    assert.ok(
      result.results[0].warnings[0].text.includes('transition-duration')
    );
  });

  it('should accept Carbon SCSS duration variables', async () => {
    const result = await stylelint.lint({
      code: '.test { transition-duration: $duration-fast-01; }',
      config: {
        plugins: [configPath],
        rules: {
          'carbon/motion-duration-use': true,
        },
      },
    });

    assert.strictEqual(result.errored, false);
  });

  it('should accept Carbon CSS custom properties', async () => {
    const result = await stylelint.lint({
      code: '.test { animation-duration: var(--cds-duration-fast-01); }',
      config: {
        plugins: [configPath],
        rules: {
          'carbon/motion-duration-use': [
            true,
            { acceptCarbonCustomProp: true },
          ],
        },
      },
    });

    assert.strictEqual(result.errored, false);
  });

  it('should accept 0 values', async () => {
    const result = await stylelint.lint({
      code: '.test { transition-duration: 0s; }',
      config: {
        plugins: [configPath],
        rules: {
          'carbon/motion-duration-use': true,
        },
      },
    });

    assert.strictEqual(result.errored, false);
  });

  it('should validate animation-duration property', async () => {
    const result = await stylelint.lint({
      code: '.test { animation-duration: 500ms; }',
      config: {
        plugins: [configPath],
        rules: {
          'carbon/motion-duration-use': true,
        },
      },
    });

    assert.strictEqual(result.errored, true);
  });

  const duration = 'carbon/motion-duration-use';
  const easing = 'carbon/motion-easing-use';
  for (const [first, second] of [
    [duration, easing],
    [easing, duration],
  ]) {
    const fix = (code: string) =>
      stylelint.lint({
        code,
        fix: true,
        customSyntax: 'postcss-scss',
        config: {
          plugins: [configPath],
          rules: { [first]: true, [second]: true },
        },
      });

    it(`fixes both transition tokens with ${first} first`, async () => {
      const result = await fix(
        '.a {\n  transition: opacity 110ms cubic-bezier(0.2, 0, 0.38, 0.9);\n}\n'
      );
      assert.strictEqual(
        result.code,
        '.a {\n  transition: opacity $duration-fast-02 $easing-standard-productive;\n}\n'
      );
      assert.deepStrictEqual(result.results[0].warnings, []);
    });

    it(`preserves surrounding values on repeated fixes with ${first} first`, async () => {
      const result = await fix(`.a {
  transition: all 0s ease 110ms, 110ms,
    opacity  110ms /* keep */ cubic-bezier(0.2, 0, 0.38, 0.9) 70ms allow-discrete,
    transform motion.$duration-fast-02 cubic-bezier(0, 0, 0.38, 0.9) 150ms,
    var(--time, 110ms) cubic-bezier(0, 0, 0.38, 0.9) 70ms;
  animation: slide 110ms cubic-bezier(0.2, 0, 0.38, 0.9) 70ms infinite;
}`);
      assert.strictEqual(
        result.code,
        `.a {
  transition: all 0s ease 110ms, $duration-fast-02,
    opacity  $duration-fast-02 /* keep */ $easing-standard-productive 70ms allow-discrete,
    transform motion.$duration-fast-02 $easing-entrance-productive 150ms,
    var(--time, 110ms) $easing-entrance-productive 70ms;
  animation: slide $duration-fast-02 $easing-standard-productive 70ms infinite;
}`
      );
      assert.deepStrictEqual(result.results[0].warnings, []);
      const rerun = await fix(result.code);
      assert.strictEqual(rerun.code, result.code);
      assert.deepStrictEqual(rerun.results[0].warnings, []);
    });
  }
});
