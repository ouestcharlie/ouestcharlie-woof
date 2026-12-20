import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import Pager from './Pager.svelte';

function textSnippet(text, className) {
  return createRawSnippet(() => ({
    render: () => `<div class="${className}">${text}</div>`,
  }));
}

function makeProps(overrides = {}) {
  return {
    label: '3 of 10',
    previousLabel: 'Previous',
    nextLabel: 'Next',
    hasPrevious: true,
    hasNext: true,
    onPrevious: vi.fn(),
    onNext: vi.fn(),
    ...overrides,
  };
}

describe('Pager — before/after snippets', () => {
  it('renders the before and after snippets around the controls', () => {
    const { container, getByText } = render(Pager, {
      props: makeProps({
        before: textSnippet('prev-strip', 'prev-marker'),
        after: textSnippet('next-strip', 'next-marker'),
      }),
    });
    expect(getByText('3 of 10')).toBeTruthy();
    expect(container.querySelector('.prev-marker')).toBeTruthy();
    expect(container.querySelector('.next-marker')).toBeTruthy();
    // Order in the DOM: before, controls, after.
    const children = Array.from(container.querySelector('footer').children);
    const classesOf = (el) => el.className;
    const beforeIndex = children.findIndex((c) => c.querySelector('.prev-marker'));
    const controlsIndex = children.findIndex((c) => classesOf(c).includes('controls'));
    const afterIndex = children.findIndex((c) => c.querySelector('.next-marker'));
    expect(beforeIndex).toBeLessThan(controlsIndex);
    expect(controlsIndex).toBeLessThan(afterIndex);
  });

  it('MediaGrid-style usage (no before/after) renders no side group', () => {
    const { container } = render(Pager, { props: makeProps() });
    expect(container.querySelectorAll('.side').length).toBe(0);
  });

  it('shows no controls, and no strip, when error is set', () => {
    const { container, getByRole } = render(Pager, {
      props: makeProps({
        error: 'Boom',
        before: textSnippet('prev-strip', 'prev-marker'),
        after: textSnippet('next-strip', 'next-marker'),
      }),
    });
    expect(getByRole('status')).toHaveTextContent('Boom');
    expect(container.querySelector('.controls')).toBeNull();
    expect(container.querySelectorAll('.side').length).toBe(0);
  });

  it('hides the strip together with the controls when hidden is set', () => {
    const { container } = render(Pager, {
      props: makeProps({
        hidden: true,
        before: textSnippet('prev-strip', 'prev-marker'),
        after: textSnippet('next-strip', 'next-marker'),
      }),
    });
    const sides = container.querySelectorAll('.side');
    expect(sides.length).toBe(2);
    for (const side of sides) expect(side.classList.contains('hidden')).toBe(true);
  });
});
