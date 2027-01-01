/**
 * Copyright IBM Corp. 2026
 *
 * This source code is licensed under the Apache-2.0 license found in the
 * LICENSE file in the root directory of this source tree.
 */

import stylelint from 'stylelint';
import valueParser from 'postcss-value-parser';
import {
  shouldValidateProperty,
  cleanScssValue,
  extractCssVarName,
  isCssCustomProperty,
  validateValue,
  parseValue,
  isCalcExpression,
  validateCalcExpression,
  isSpacingTransformFunction,
  validateTransformFunction,
  isRgbaFunction,
  validateRgbaFunction,
  isCarbonTypeFunction,
  validateCarbonTypeFunction,
  isCarbonMotionFunction,
  validateCarbonMotionFunction,
  isValidSpacingValue,
  validateRadiusCalc,
  resolveFileVariables,
  isVariableDeclaration,
  findDeprecatedLayoutTokens,
  replaceDeprecatedLayoutTokens,
} from './validators.js';
import { loadLayoutTokens, loadMotionTokens } from './carbon-tokens.js';
import {
  isTimeDuration,
  isTimingFunction,
  parseFont,
  parseBorder,
  parseOutline,
  splitByComma,
  reconstructFont,
  reconstructBorder,
  reconstructOutline,
} from './parse-shorthand.js';
import type {
  CarbonToken,
  TokenCollection,
  BaseRuleOptions,
} from '../types/index.js';

/**
 * Check if a property is a shorthand property
 */
function isShorthandProperty(prop: string): boolean {
  return ['transition', 'animation', 'font', 'border', 'outline'].includes(
    prop
  );
}

// Only the first time is a duration. Do not promote a delay to duration
// after a fix, or when an earlier variable could already supply the time.
function findDuration(
  entry: valueParser.Node[],
  carbonPrefix = 'cds'
): valueParser.Node | undefined {
  const { duration, easing } = loadMotionTokens();
  for (const node of entry) {
    if (node.type === 'space' || node.type === 'comment') continue;
    const part = valueParser.stringify(node);
    if (isTimeDuration(part)) return part === '0s' ? undefined : node;
    if (isTimingFunction(part)) continue;

    const customProperty = isCssCustomProperty(part);
    const name = customProperty
      ? extractCssVarName(part)?.replace(`--${carbonPrefix}-`, '--cds-')
      : cleanScssValue(part);
    if (name?.startsWith('$') || customProperty) {
      if (easing.some((token) => token.name === name)) continue;
      if (duration.some((token) => token.name === name)) return;
      // An unknown variable could be the property or the duration. Only
      // two explicit times make the duration unambiguous in that case.
      const times = entry.filter(
        (item) => item.type === 'word' && isTimeDuration(item.value)
      );
      return times.length === 2 && times[0].value !== '0s'
        ? times[0]
        : undefined;
    }
    const dimension = valueParser.unit(part);
    if (
      node.type === 'function' ||
      (dimension && /^m?s$/i.test(dimension.unit))
    ) {
      return;
    }
  }
  return undefined;
}

/**
 * Validate shorthand property values based on the rule
 */
function validateShorthandProperty(
  prop: string,
  value: string,
  ruleName: string,
  tokens: CarbonToken[],
  options: BaseRuleOptions
): Array<{
  isValid: boolean;
  message?: string;
  component?: string;
  suggestedFix?: string;
  originalValue?: string;
  applyFix?: () => string;
}> {
  const results: Array<{
    isValid: boolean;
    message?: string;
    component?: string;
    suggestedFix?: string;
    originalValue?: string;
    applyFix?: () => string;
  }> = [];

  if (prop === 'transition' || prop === 'animation') {
    const duration = ruleName === 'carbon/motion-duration-use';
    if (!duration && ruleName !== 'carbon/motion-easing-use') return results;

    // Keep references to the original nodes so fixing one entry cannot change
    // an identical value in another entry, a delay, or a function argument.
    const parsed = valueParser(value);
    // A Sass expression split across nodes is not a standalone time or easing.
    if (parsed.nodes.some((node) => /#\{[^}]*$/.test(node.value))) {
      return results;
    }
    const entries: valueParser.Node[][] = [[]];
    for (const node of parsed.nodes) {
      if (node.type === 'div' && node.value === ',') entries.push([]);
      else entries[entries.length - 1].push(node);
    }

    for (const entry of entries) {
      const target = duration
        ? findDuration(entry, options.carbonPrefix)
        : entry
            .filter((node) => isTimingFunction(valueParser.stringify(node)))
            .at(-1);
      if (!target) continue;

      const part = valueParser.stringify(target);
      const validation = isCarbonMotionFunction(part)
        ? validateCarbonMotionFunction(part)
        : validateValue(part, tokens, options);
      if (validation.isValid) continue;

      const component = duration ? 'duration' : 'timing-function';
      const replacement = validation.suggestedFix;
      results.push({
        isValid: false,
        message: `${prop} ${component} ${validation.message || 'is invalid'}`,
        component,
        originalValue: valueParser.stringify(entry).trim(),
        suggestedFix: replacement
          ? valueParser
              .stringify(entry, (node) =>
                node === target ? replacement : undefined
              )
              .trim()
          : undefined,
        applyFix: replacement
          ? () => {
              target.type = 'word';
              target.value = replacement;
              return parsed.toString();
            }
          : undefined,
      });
    }
    return results;
  }

  const values = splitByComma(value);
  for (const singleValue of values) {
    if (prop === 'font') {
      const parsed = parseFont(singleValue);

      // Validate font properties for type-use rule
      if (ruleName === 'carbon/type-use') {
        // Validate font-size
        if (parsed.size) {
          let validation;
          if (isCarbonTypeFunction(parsed.size)) {
            validation = validateCarbonTypeFunction(parsed.size);
          } else {
            validation = validateValue(parsed.size, tokens, {
              acceptUndefinedVariables: options.acceptUndefinedVariables,
              acceptCarbonCustomProp: options.acceptCarbonCustomProp,
              acceptValues: options.acceptValues,
              carbonPrefix: options.carbonPrefix,
            });
          }
          if (!validation.isValid) {
            // Generate suggested fix if available
            let suggestedFix: string | undefined;
            if (validation.suggestedFix) {
              const fixedParsed = { ...parsed, size: validation.suggestedFix };
              suggestedFix = reconstructFont(fixedParsed);
            }

            results.push({
              isValid: false,
              message: `font-size ${validation.message || 'is invalid'}`,
              component: 'size',
              suggestedFix,
              originalValue: singleValue,
            });
          }
        }

        // Validate font-family
        if (parsed.family) {
          let validation;
          if (isCarbonTypeFunction(parsed.family)) {
            validation = validateCarbonTypeFunction(parsed.family);
          } else {
            validation = validateValue(parsed.family, tokens, {
              acceptUndefinedVariables: options.acceptUndefinedVariables,
              acceptCarbonCustomProp: options.acceptCarbonCustomProp,
              acceptValues: options.acceptValues,
              carbonPrefix: options.carbonPrefix,
            });
          }
          if (!validation.isValid) {
            // Generate suggested fix if available
            let suggestedFix: string | undefined;
            if (validation.suggestedFix) {
              const fixedParsed = {
                ...parsed,
                family: validation.suggestedFix,
              };
              suggestedFix = reconstructFont(fixedParsed);
            }

            results.push({
              isValid: false,
              message: `font-family ${validation.message || 'is invalid'}`,
              component: 'family',
              suggestedFix,
              originalValue: singleValue,
            });
          }
        }

        // Validate line-height
        if (parsed.lineHeight) {
          const validation = validateValue(parsed.lineHeight, tokens, {
            acceptUndefinedVariables: options.acceptUndefinedVariables,
            acceptCarbonCustomProp: options.acceptCarbonCustomProp,
            acceptValues: options.acceptValues,
            carbonPrefix: options.carbonPrefix,
          });
          if (!validation.isValid) {
            // Generate suggested fix if available
            let suggestedFix: string | undefined;
            if (validation.suggestedFix) {
              const fixedParsed = {
                ...parsed,
                lineHeight: validation.suggestedFix,
              };
              suggestedFix = reconstructFont(fixedParsed);
            }

            results.push({
              isValid: false,
              message: `line-height ${validation.message || 'is invalid'}`,
              component: 'line-height',
              suggestedFix,
              originalValue: singleValue,
            });
          }
        }
      }
    } else if (prop === 'border' || prop === 'outline') {
      const parsed =
        prop === 'border'
          ? parseBorder(singleValue)
          : parseOutline(singleValue);

      // Validate color for theme-use rule
      if (ruleName === 'carbon/theme-use' && parsed.color) {
        let validation;
        if (isRgbaFunction(parsed.color)) {
          validation = validateRgbaFunction(parsed.color, tokens);
        } else {
          validation = validateValue(parsed.color, tokens, {
            acceptUndefinedVariables: options.acceptUndefinedVariables,
            acceptCarbonCustomProp: options.acceptCarbonCustomProp,
            acceptValues: options.acceptValues,
            carbonPrefix: options.carbonPrefix,
            validateGradients:
              'validateGradients' in options
                ? (options.validateGradients as
                    'recommended' | 'strict' | undefined)
                : undefined,
          });
        }
        if (!validation.isValid) {
          // Generate suggested fix if available
          let suggestedFix: string | undefined;
          if (validation.suggestedFix) {
            const fixedParsed = { ...parsed, color: validation.suggestedFix };
            suggestedFix =
              prop === 'border'
                ? reconstructBorder(fixedParsed)
                : reconstructOutline(fixedParsed);
          }

          results.push({
            isValid: false,
            message: `${prop}-color ${validation.message || 'is invalid'}`,
            component: 'color',
            suggestedFix,
            originalValue: singleValue,
          });
        }
      }
    }
  }

  return results;
}

const { createPlugin, utils } = stylelint;

export interface RuleConfig<T extends BaseRuleOptions = BaseRuleOptions> {
  /** Rule name (e.g., 'carbon/theme-use') */
  ruleName: string;

  /** Default options for the rule */
  defaultOptions: T;

  /** Function to load tokens for this rule */
  tokenLoader: (options?: T) => CarbonToken[] | TokenCollection;

  /** Optional function to check if a value should be skipped before validation */
  shouldSkipValue?: (value: string, prop: string) => boolean;

  /** Optional function to extract tokens from TokenCollection */
  extractTokens?: (tokens: CarbonToken[] | TokenCollection) => CarbonToken[];
}

/**
 * Create a Carbon token validation rule with standard behavior
 */
export function createCarbonRule<T extends BaseRuleOptions = BaseRuleOptions>(
  config: RuleConfig<T>
): stylelint.Plugin {
  const {
    ruleName,
    defaultOptions,
    tokenLoader,
    shouldSkipValue,
    extractTokens,
  } = config;

  const messages = utils.ruleMessages(ruleName, {
    rejected: (prop: string, value: string, message: string) =>
      `${prop}: ${message}: "${value}"`,
    expected: (prop: string, value: string, suggestion: string) =>
      `${prop}: Expected Carbon token instead of "${value}". Consider using: ${suggestion}`,
    deprecated: (prop: string, token: string, replacement: string) =>
      `${prop}: "${token}" is deprecated. Use ${replacement} instead`,
  });

  const meta = {
    url: `https://github.com/carbon-design-system/stylelint-plugin-carbon-tokens/tree/main/src/rules/${ruleName.replace('carbon/', '')}/README.md`,
    fixable: true,
  };

  const ruleFunction: stylelint.Rule<boolean, T> = (
    primaryOption,
    secondaryOptions
  ) => {
    return async (root, result) => {
      const validOptions = utils.validateOptions(
        result,
        ruleName,
        {
          actual: primaryOption,
          possible: [true, false],
        },
        {
          actual: secondaryOptions,
          possible: {
            includeProps: [() => true],
            acceptValues: [() => true],
            acceptUndefinedVariables: [() => true],
            acceptCarbonCustomProp: [() => true],
            carbonPrefix: [() => true],
            experimentalFixTheme: [() => true],
            trackFileVariables: [() => true],
            validateVariables: [() => true],
            validateGradients: [() => true],
            warnDeprecatedTokens: [() => true],
          },
          optional: true,
        }
      );

      if (!validOptions || !primaryOption) {
        return;
      }

      const options: T = {
        ...defaultOptions,
        ...secondaryOptions,
        // Default trackFileVariables to true for v4 compatibility
        trackFileVariables: secondaryOptions?.trackFileVariables ?? true,
      } as T;

      // Load tokens (pass options for rules that need them, like theme-use)
      const loadedTokens = tokenLoader(options);
      const tokens = extractTokens
        ? extractTokens(loadedTokens)
        : (loadedTokens as CarbonToken[]);

      // For theme-use rule, also load layout tokens for calc() validation
      let layoutTokensForCalc: CarbonToken[] = [];
      if (ruleName === 'carbon/theme-use') {
        const layoutCollection = loadLayoutTokens();
        layoutTokensForCalc = [
          ...layoutCollection.spacing,
          ...layoutCollection.layout,
          ...layoutCollection.container,
          ...layoutCollection.fluidSpacing,
          ...layoutCollection.iconSize,
        ];
      }

      // Track file-level SCSS variable declarations if enabled
      const fileVariables = new Map<string, string>();

      if (options.trackFileVariables) {
        // First pass: collect variable declarations
        root.walkDecls((decl) => {
          if (isVariableDeclaration(decl.prop)) {
            // Resolve the value using currently known variables (for variable chains)
            const resolvedValue = resolveFileVariables(
              decl.value,
              fileVariables
            );
            // Store the resolved value
            fileVariables.set(decl.prop, resolvedValue);
          }
        });
      }

      // Validate variable declarations if validateVariables is configured
      if (options.validateVariables && options.validateVariables.length > 0) {
        root.walkDecls((decl) => {
          // Check if this is a SCSS variable declaration that matches validateVariables
          if (
            isVariableDeclaration(decl.prop) &&
            shouldValidateProperty(decl.prop, options.validateVariables || [])
          ) {
            // Validate the value assigned to this variable
            const values = parseValue(decl.value);

            for (const value of values) {
              // Skip validation for values that are already valid (Carbon tokens, etc.)
              let validation;

              // Check for special function validation based on rule
              if (ruleName === 'carbon/layout-use') {
                if (isCalcExpression(value)) {
                  validation = validateCalcExpression(value, tokens);
                } else if (isSpacingTransformFunction(value)) {
                  validation = validateTransformFunction(value, tokens);
                } else {
                  validation = validateValue(value, tokens, {
                    acceptUndefinedVariables: options.acceptUndefinedVariables,
                    acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                    acceptValues: options.acceptValues,
                    carbonPrefix: options.carbonPrefix,
                    validateVariables: [], // Don't recursively validate
                  });
                }
              } else if (
                ruleName === 'carbon/border-radius-use' &&
                isCalcExpression(value)
              ) {
                validation = validateRadiusCalc(value, tokens);
              } else if (ruleName === 'carbon/motion-duration-use') {
                validation = validateValue(value, tokens, {
                  acceptUndefinedVariables: options.acceptUndefinedVariables,
                  acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                  acceptValues: options.acceptValues,
                  carbonPrefix: options.carbonPrefix,
                  validateVariables: [],
                });
              } else if (ruleName === 'carbon/motion-easing-use') {
                if (isCarbonMotionFunction(value)) {
                  validation = validateCarbonMotionFunction(value);
                } else {
                  validation = validateValue(value, tokens, {
                    acceptUndefinedVariables: options.acceptUndefinedVariables,
                    acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                    acceptValues: options.acceptValues,
                    carbonPrefix: options.carbonPrefix,
                    validateVariables: [],
                  });
                }
              } else if (ruleName === 'carbon/type-use') {
                if (isCarbonTypeFunction(value)) {
                  validation = validateCarbonTypeFunction(value);
                } else {
                  validation = validateValue(value, tokens, {
                    acceptUndefinedVariables: options.acceptUndefinedVariables,
                    acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                    acceptValues: options.acceptValues,
                    carbonPrefix: options.carbonPrefix,
                    validateVariables: [],
                  });
                }
              } else if (ruleName === 'carbon/theme-use') {
                if (isRgbaFunction(value)) {
                  validation = validateRgbaFunction(value, tokens);
                } else {
                  validation = validateValue(value, tokens, {
                    acceptUndefinedVariables: options.acceptUndefinedVariables,
                    acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                    acceptValues: options.acceptValues,
                    carbonPrefix: options.carbonPrefix,
                    validateVariables: [],
                    validateGradients:
                      'validateGradients' in options
                        ? (options.validateGradients as
                            'recommended' | 'strict' | undefined)
                        : undefined,
                  });
                }
              } else {
                // Default validation for other rules
                validation = validateValue(value, tokens, {
                  acceptUndefinedVariables: options.acceptUndefinedVariables,
                  acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                  acceptValues: options.acceptValues,
                  carbonPrefix: options.carbonPrefix,
                  validateVariables: [],
                });
              }

              if (!validation.isValid) {
                const message = validation.suggestedFix
                  ? messages.expected(decl.prop, value, validation.suggestedFix)
                  : messages.rejected(
                      decl.prop,
                      value,
                      validation.message || 'Invalid value'
                    );

                utils.report({
                  message,
                  node: decl,
                  result,
                  ruleName,
                  fix: validation.suggestedFix
                    ? () => {
                        decl.value = decl.value.replace(
                          value,
                          validation.suggestedFix!
                        );
                      }
                    : undefined,
                });
              }
            }
          }
        });
      }

      root.walkDecls((decl) => {
        const prop = decl.prop;

        // Layout rule (opt-in): warn about deprecated layout tokens in any
        // declaration, including variable declarations
        if (
          ruleName === 'carbon/layout-use' &&
          'warnDeprecatedTokens' in options &&
          options.warnDeprecatedTokens === true
        ) {
          for (const { token, replacement } of findDeprecatedLayoutTokens(
            decl.value,
            options.carbonPrefix
          )) {
            utils.report({
              message: messages.deprecated(prop, token, replacement),
              node: decl,
              word: token,
              result,
              ruleName,
              severity: 'warning',
              fix: () => {
                decl.value = replaceDeprecatedLayoutTokens(
                  decl.value,
                  options.carbonPrefix
                );
              },
            });
          }
        }

        // Check if this property should be validated
        if (!shouldValidateProperty(prop, options.includeProps || [])) {
          return;
        }

        // Handle shorthand properties
        if (isShorthandProperty(prop)) {
          // PostCSS removes comments from decl.value. Only use raw text if
          // it still belongs to the current value after previous fixes.
          const raw = decl.raws.value;
          const motion = prop === 'transition' || prop === 'animation';
          const source = motion && raw?.value === decl.value ? raw : undefined;
          const validations = validateShorthandProperty(
            prop,
            source?.raw ?? decl.value,
            ruleName,
            tokens,
            options
          );

          for (const validation of validations) {
            if (!validation.isValid) {
              const message = validation.suggestedFix
                ? messages.expected(
                    prop,
                    validation.originalValue || decl.value,
                    validation.suggestedFix
                  )
                : messages.rejected(
                    prop,
                    decl.value,
                    validation.message || 'Invalid value'
                  );

              utils.report({
                message,
                node: decl,
                result,
                ruleName,
                fix:
                  validation.suggestedFix &&
                  validation.originalValue &&
                  // SCSS line comments have a different raw representation.
                  !(source && 'scss' in source)
                    ? () => {
                        if (validation.applyFix) {
                          decl.value = validation.applyFix();
                          return;
                        }
                        // Replace the specific shorthand value with the fixed version
                        const newValue = decl.value.replace(
                          validation.originalValue!,
                          validation.suggestedFix!
                        );
                        decl.value = newValue;
                      }
                    : undefined,
              });
            }
          }
          return;
        }

        // Resolve file variables if tracking is enabled
        const resolvedDeclValue = options.trackFileVariables
          ? resolveFileVariables(decl.value, fileVariables)
          : decl.value;

        // Parse the resolved value into individual parts
        const values = parseValue(resolvedDeclValue);

        for (const value of values) {
          // Allow rule-specific skipping logic
          if (shouldSkipValue && shouldSkipValue(value, prop)) {
            continue;
          }

          // Check for special function validation based on rule
          let validation;
          if (ruleName === 'carbon/layout-use') {
            // Layout rule: validate calc() and spacing-related transform functions
            if (isCalcExpression(value)) {
              validation = validateCalcExpression(value, tokens);
            } else if (isSpacingTransformFunction(value)) {
              // Only validate translate functions (spacing-related)
              validation = validateTransformFunction(value, tokens);
            } else if (
              value.match(
                /^(rotate|scale|scaleX|scaleY|skew|matrix|perspective)\s*\(/
              )
            ) {
              // Skip validation for non-spacing transform functions
              validation = { isValid: true };
            } else if (isValidSpacingValue(value, tokens)) {
              // Valid spacing value (includes proportional units like -100%, 50vw, etc.)
              validation = { isValid: true };
            } else {
              validation = validateValue(value, tokens, {
                acceptUndefinedVariables: options.acceptUndefinedVariables,
                acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                acceptValues: options.acceptValues,
                carbonPrefix: options.carbonPrefix,
                validateVariables: options.validateVariables,
              });
            }
          } else if (ruleName === 'carbon/theme-use') {
            // Theme rule: validate rgba() function and calc() expressions
            if (isRgbaFunction(value)) {
              validation = validateRgbaFunction(value, tokens);
            } else if (isCalcExpression(value)) {
              // Validate calc() expressions using layout tokens (for spacing in box-shadow, border, outline)
              validation = validateCalcExpression(value, layoutTokensForCalc);
            } else {
              validation = validateValue(value, tokens, {
                acceptUndefinedVariables: options.acceptUndefinedVariables,
                acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                acceptValues: options.acceptValues,
                carbonPrefix: options.carbonPrefix,
                validateVariables: options.validateVariables,
                validateGradients:
                  'validateGradients' in options
                    ? (options.validateGradients as
                        'recommended' | 'strict' | undefined)
                    : undefined,
              });
            }
          } else if (ruleName === 'carbon/border-radius-use') {
            // Radius rule: validate calc() for concentric corners
            if (isCalcExpression(value)) {
              validation = validateRadiusCalc(value, tokens);
            } else {
              validation = validateValue(value, tokens, {
                acceptUndefinedVariables: options.acceptUndefinedVariables,
                acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                acceptValues: options.acceptValues,
                carbonPrefix: options.carbonPrefix,
                validateVariables: options.validateVariables,
              });
            }
          } else if (ruleName === 'carbon/type-use') {
            // Type rule: validate Carbon type functions
            if (isCarbonTypeFunction(value)) {
              validation = validateCarbonTypeFunction(value);
            } else {
              validation = validateValue(value, tokens, {
                acceptUndefinedVariables: options.acceptUndefinedVariables,
                acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                acceptValues: options.acceptValues,
                carbonPrefix: options.carbonPrefix,
                validateVariables: options.validateVariables,
              });
            }
          } else if (
            ruleName === 'carbon/motion-duration-use' ||
            ruleName === 'carbon/motion-easing-use'
          ) {
            // Motion rules: validate Carbon motion() function
            if (isCarbonMotionFunction(value)) {
              validation = validateCarbonMotionFunction(value);
            } else {
              validation = validateValue(value, tokens, {
                acceptUndefinedVariables: options.acceptUndefinedVariables,
                acceptCarbonCustomProp: options.acceptCarbonCustomProp,
                acceptValues: options.acceptValues,
                carbonPrefix: options.carbonPrefix,
                validateVariables: options.validateVariables,
              });
            }
          } else {
            // Other rules: standard validation
            validation = validateValue(value, tokens, {
              acceptUndefinedVariables: options.acceptUndefinedVariables,
              acceptCarbonCustomProp: options.acceptCarbonCustomProp,
              acceptValues: options.acceptValues,
              carbonPrefix: options.carbonPrefix,
              validateVariables: options.validateVariables,
            });
          }

          if (!validation.isValid) {
            // Report error with fix callback
            const message = validation.suggestedFix
              ? messages.expected(prop, value, validation.suggestedFix)
              : messages.rejected(
                  prop,
                  value,
                  validation.message || 'Invalid value'
                );

            utils.report({
              message,
              node: decl,
              result,
              ruleName,
              fix: validation.suggestedFix
                ? () => {
                    const newValue = decl.value.replace(
                      value,
                      validation.suggestedFix!
                    );
                    decl.value = newValue;
                  }
                : undefined,
            });
          }
        }
      });
    };
  };

  ruleFunction.ruleName = ruleName;
  ruleFunction.messages = messages;
  ruleFunction.meta = meta;

  return createPlugin(ruleName, ruleFunction);
}
