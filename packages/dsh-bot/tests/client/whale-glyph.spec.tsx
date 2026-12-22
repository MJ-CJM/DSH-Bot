// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import type { ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BotAvatar } from '../../src/client/components/BotAvatar.js';
import { GroupAvatar } from '../../src/client/components/GroupAvatar.js';
import { WHALE_PATH } from '../../src/client/components/WhaleGlyph.js';
import { BOT_BRAND_PARTS, BOT_BRAND_VIEW_BOX } from '../../src/shared/bot-brand.js';
import { mountClient } from './helpers.js';

const EXPECTED_FILLS: Record<(typeof BOT_BRAND_PARTS)[number]['id'], [string, string]> = {
  glasses: ['#53D4AF', '#0B1739'],
  sleeping: ['#777AF5', '#0B1739'],
  classic: ['#3167FA', '#0B1739'],
};

function expectColorfulBrandSvg(svg: Element, size?: number) {
  if (size !== undefined) {
    expect(svg.getAttribute('width')).toBe(String(size));
    expect(svg.getAttribute('height')).toBe(String(size));
  }
  expect(svg.getAttribute('viewBox')).toBe(BOT_BRAND_VIEW_BOX);
  expect(svg.getAttribute('aria-hidden')).toBe('true');
  expect(svg.getAttribute('data-bot-brand')).toBe('companions');
  expect(svg.hasAttribute('data-bot-brand-color')).toBe(true);
  expect(svg.getAttribute('fill-rule')).toBe('evenodd');
  expect(svg.querySelector(':not(g):not(path)')).toBeNull();
  const groups = [...svg.querySelectorAll('g[data-bot-brand-part]')];
  expect(groups.map((group) => group.getAttribute('data-bot-brand-part'))).toEqual(['glasses', 'sleeping', 'classic']);
  groups.forEach((group, index) => {
    const part = required(BOT_BRAND_PARTS[index]);
    const paths = [...group.querySelectorAll('path')];
    expect(paths).toHaveLength(2);
    expect(paths.map((path) => path.getAttribute('d'))).toEqual([
      [part.outline, part.negative].filter(Boolean).join(' '),
      part.details,
    ]);
    expect(paths.map((path) => path.getAttribute('fill'))).toEqual(EXPECTED_FILLS[part.id]);
  });
}

describe('Bots navigation brand', () => {
  it('renders the colorful three-whale mark in the registered slot at both host sizes', async () => {
    const app = await mountClient();
    try {
      const entry = app.core.entries('sidebar.panellist').find(({ options }) => options.id === 'dsh-bot');
      if (!entry) throw new Error('Bots navigation slot was not registered');
      const Icon = entry.component as ComponentType<{ size: number }>;
      for (const size of [16, 18]) {
        const markup = renderToStaticMarkup(<Icon size={size} />);
        const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
        expectColorfulBrandSvg(svg, size);
      }
    } finally {
      await app.dispose();
    }
  });
});

it('keeps the classic personal Bot avatar and uses the colorful shared mark for groups without member faces', () => {
  const parser = new DOMParser();
  const botMarkup = renderToStaticMarkup(<BotAvatar bot={{ id: 'alpha-bot' }} />);
  const bot = parser.parseFromString(botMarkup, 'text/html');
  const group = parser.parseFromString(renderToStaticMarkup(<GroupAvatar />), 'text/html');
  expect(botMarkup).not.toMatch(/#[\da-f]{3,8}\b|(?:rgb|hsl)a?\s*\(/i);
  expect([...bot.querySelectorAll('svg path')].map((path) => path.getAttribute('d'))).toEqual([WHALE_PATH]);
  const groupSvg = group.querySelector('[data-group-avatar="whales"] svg');
  if (!groupSvg) throw new Error('Missing fallback GroupAvatar svg');
  expectColorfulBrandSvg(groupSvg);
});
