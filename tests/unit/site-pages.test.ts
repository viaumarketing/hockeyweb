// A league's own pages and menu links, the rules: page addresses, the menu's order (pages and links
// in one list), moving an entry, web addresses for links (http and https only) and the French text.
import { describe, expect, it } from 'vitest';
import {
  freeSlug, isPageStatus, menuEntries, menuUrl, moveEntry, pageSlug, pageSlugProblem, pageText, pick, type MenuLink, type MenuPage,
} from '@/lib/site/page-rules';

describe('page addresses', () => {
  it('accepts lowercase letters, digits and dashes', () => {
    expect(pageSlugProblem('tickets')).toBeNull();
    expect(pageSlugProblem('code-of-conduct-2026')).toBeNull();
    expect(pageSlugProblem('a')).toBeNull();
  });

  it('refuses an empty address, capitals, spaces, dashes at the ends and long ones', () => {
    expect(pageSlugProblem('')).toBe('Give the page an address.');
    for (const bad of ['Tickets', 'two words', '-tickets', 'tickets-', 'tick_ets', 'été', 'a'.repeat(81)]) expect(pageSlugProblem(bad)).not.toBeNull();
    expect(pageSlugProblem('a'.repeat(80))).toBeNull();
  });

  it('writes a typed address the way addresses are, or makes one from the title', () => {
    expect(pageSlug('Code of Conduct', 'Anything')).toEqual({ slug: 'code-of-conduct', typed: true });
    expect(pageSlug('  ', 'Billets et abonnements')).toEqual({ slug: 'billets-et-abonnements', typed: false });
    expect(pageSlug(null, 'Équipe d’été!')).toEqual({ slug: 'equipe-d-ete', typed: false });
    expect(pageSlug('', 'x'.repeat(120)).slug).toHaveLength(80);
  });

  it('finds the first free address', () => {
    expect(freeSlug('tickets', [])).toBe('tickets');
    expect(freeSlug('tickets', ['tickets'])).toBe('tickets-2');
    expect(freeSlug('tickets', new Set(['tickets', 'tickets-2', 'tickets-3']))).toBe('tickets-4');
    // never longer than the most an address can be
    const long = 'a'.repeat(79) + 'b';
    const next = freeSlug(long, [long]);
    expect(next).toHaveLength(80);
    expect(next.endsWith('-2')).toBe(true);
    expect(pageSlugProblem(next)).toBeNull();
  });

  it('knows a page’s statuses', () => {
    expect(isPageStatus('draft')).toBe(true);
    expect(isPageStatus('published')).toBe(true);
    expect(isPageStatus('archived')).toBe(false);
    expect(isPageStatus(undefined)).toBe(false);
  });
});

describe('menu links', () => {
  it('takes whole http and https web addresses', () => {
    expect(menuUrl('https://tickets.example.com')).toBe('https://tickets.example.com/');
    expect(menuUrl('http://shop.example.com/jerseys?size=m')).toBe('http://shop.example.com/jerseys?size=m');
    expect(menuUrl('  www.example.com/store ')).toBe('https://www.example.com/store');
  });

  it('refuses anything else', () => {
    for (const bad of ['', '   ', 'tickets', '/p/tickets', 'javascript:alert(1)', 'mailto:office@example.com', 'ftp://files.example.com', 'data:text/html,hi', 'https://', `https://example.com/${'a'.repeat(500)}`]) {
      expect(menuUrl(bad), bad).toBeNull();
    }
    expect(menuUrl(null)).toBeNull();
    expect(menuUrl(undefined)).toBeNull();
  });
});

describe('languages', () => {
  it('picks the French text for a French reader when there is some', () => {
    expect(pick('fr', 'Tickets', 'Billets')).toBe('Billets');
    expect(pick('fr', 'Tickets', '  ')).toBe('Tickets');
    expect(pick('fr', 'Tickets', null)).toBe('Tickets');
    expect(pick('en', 'Tickets', 'Billets')).toBe('Tickets');
  });

  it('shows a page in the reader’s language and says which language it is in', () => {
    const both = { title: 'Tickets', body: 'Buy them at the rink.', titleFr: 'Billets', bodyFr: 'À l’aréna.' };
    expect(pageText(both, 'en')).toEqual({ title: 'Tickets', body: 'Buy them at the rink.', lang: 'en' });
    expect(pageText(both, 'fr')).toEqual({ title: 'Billets', body: 'À l’aréna.', lang: 'fr' });
    // a French title alone: the English body, marked English
    expect(pageText({ ...both, bodyFr: null }, 'fr')).toEqual({ title: 'Billets', body: 'Buy them at the rink.', lang: 'en' });
    expect(pageText({ ...both, titleFr: null, bodyFr: null }, 'fr')).toEqual({ title: 'Tickets', body: 'Buy them at the rink.', lang: 'en' });
  });
});

describe('the menu', () => {
  const pages: MenuPage[] = [
    { id: 4, slug: 'contact-us', title: 'Contact us', titleFr: 'Nous joindre', sortOrder: 2 },
    { id: 2, slug: 'tickets', title: 'Tickets', titleFr: null, sortOrder: 0 },
  ];
  const links: MenuLink[] = [
    { id: 9, label: 'Store', labelFr: 'Boutique', url: 'https://shop.example.com/', sortOrder: 1 },
    { id: 7, label: 'Volunteer', labelFr: null, url: 'https://volunteer.example.com/', sortOrder: 2 },
  ];

  it('puts pages and links in one order, pages first when they share a place', () => {
    const m = menuEntries(pages, links);
    expect(m.map(e => e.key)).toEqual(['page:2', 'link:9', 'page:4', 'link:7']);
    expect(m[0]).toEqual({ key: 'page:2', kind: 'page', id: 2, label: 'Tickets', slug: 'tickets', url: null });
    expect(m[1]).toEqual({ key: 'link:9', kind: 'link', id: 9, label: 'Store', slug: null, url: 'https://shop.example.com/' });
  });

  it('labels the menu in French for a French reader', () => {
    expect(menuEntries(pages, links, 'fr').map(e => e.label)).toEqual(['Tickets', 'Boutique', 'Nous joindre', 'Volunteer']);
  });

  it('keeps entries in the same place in the order they were made', () => {
    const same = menuEntries([{ ...pages[0], id: 8, sortOrder: 0 }, { ...pages[1], id: 3, sortOrder: 0 }], [{ ...links[0], id: 5, sortOrder: 0 }, { ...links[1], id: 1, sortOrder: 0 }]);
    expect(same.map(e => e.key)).toEqual(['page:3', 'page:8', 'link:1', 'link:5']);
  });

  it('moves an entry a place up or down', () => {
    const m = menuEntries(pages, links);
    expect(moveEntry(m, 'link:9', 'up')?.map(e => e.key)).toEqual(['link:9', 'page:2', 'page:4', 'link:7']);
    expect(moveEntry(m, 'link:9', 'down')?.map(e => e.key)).toEqual(['page:2', 'page:4', 'link:9', 'link:7']);
    expect(moveEntry(m, 'page:2', 'up')).toBeNull();
    expect(moveEntry(m, 'link:7', 'down')).toBeNull();
    expect(moveEntry(m, 'page:99', 'up')).toBeNull();
    // the list given is left as it was
    expect(m.map(e => e.key)).toEqual(['page:2', 'link:9', 'page:4', 'link:7']);
  });
});
