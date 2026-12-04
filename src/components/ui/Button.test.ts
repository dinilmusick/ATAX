import test from 'node:test';
import assert from 'node:assert/strict';
import { cn } from '../../utils/cn.ts';
import { resolveButtonVariantClasses, type ButtonVariant } from './Button.tsx';

test('cn merges conflicting tailwind utilities cleanly', () => {
  assert.equal(cn('px-2 py-1 text-xs', false && 'hidden', 'px-4'), 'py-1 text-xs px-4');
});

test('resolveButtonVariantClasses returns non-empty styling for every ButtonVariant in active and inactive states', () => {
  const variants: ButtonVariant[] = [
    'default',
    'secondary',
    'accent',
    'primary',
    'softAccent',
    'ivory',
    'subtle',
    'info',
    'success',
    'warning',
    'teal',
    'danger',
    'ghost',
    'tab',
    'tile',
    'menuItem',
    'swatch',
  ];

  for (const variant of variants) {
    const inactive = resolveButtonVariantClasses(variant, false);
    const active = resolveButtonVariantClasses(variant, true);
    assert.equal(typeof inactive, 'string');
    assert.equal(typeof active, 'string');
    assert.ok(inactive.trim().length > 0, `${variant} inactive class string must be non-empty`);
    assert.ok(active.trim().length > 0, `${variant} active class string must be non-empty`);
  }

  assert.notEqual(
    resolveButtonVariantClasses('tab', false),
    resolveButtonVariantClasses('tab', true)
  );
  assert.notEqual(
    resolveButtonVariantClasses('accent', false),
    resolveButtonVariantClasses('accent', true)
  );
  assert.notEqual(
    resolveButtonVariantClasses('swatch', false),
    resolveButtonVariantClasses('swatch', true)
  );
});
