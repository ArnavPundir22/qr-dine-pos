import type { BootstrapMenuItem } from "@/components/customer/types";

export interface CategoryVisual {
  category: string;
  /** Always-present category food/drink illustration (e.g. soda + juice for Beverages). */
  illustrationUrl: string;
  /** First real uploaded dish photo from this category, if any exist. */
  dishSampleUrl: string;
  /** Short POS sub-label describing what lives in this category. */
  hint: string;
}

const CATEGORY_RULES: {
  pattern: RegExp;
  illustrationUrl: string;
  hint: string;
}[] = [
  {
    pattern: /coffee|tea|chai|espresso|latte|matcha|brew/i,
    illustrationUrl: "/images/categories/coffee.svg",
    hint: "Hot brews & iced infusions",
  },
  {
    pattern: /bev|drink|soda|juice|cooler|mocktail|shake|smoothie|bar|cocktail|lassi/i,
    illustrationUrl: "/images/categories/beverages.svg",
    hint: "Sodas, fresh juices & coolers",
  },
  {
    pattern: /soup|broth|shorba|chowder/i,
    illustrationUrl: "/images/categories/soups.svg",
    hint: "Warm kettle & spiced bowls",
  },
  {
    pattern: /starter|appetizer|small plate|tikka|kebab|chaat|tandoor|dim\s*sum|fry|fries/i,
    illustrationUrl: "/images/categories/starters.svg",
    hint: "Crisp plates & grill skewers",
  },
  {
    pattern: /wrap|roll|kathi|burger|sandwich|panini|pizza|pasta|noodle|taco|snack/i,
    illustrationUrl: "/images/categories/wraps.svg",
    hint: "Handcrafted wraps & street plates",
  },
  {
    pattern: /biryani|rice|pulao|khichdi|bowl/i,
    illustrationUrl: "/images/categories/rice.svg",
    hint: "Aromatic rice & signature bowls",
  },
  {
    pattern: /bread|naan|roti|paratha|kulcha|bun/i,
    illustrationUrl: "/images/categories/breads.svg",
    hint: "Tandoor flatbreads & crusts",
  },
  {
    pattern: /dessert|sweet|mithai|cake|pastry|kulfi|ice\s*cream|halwa|pudding/i,
    illustrationUrl: "/images/categories/desserts.svg",
    hint: "Artisanal sweets & cold treats",
  },
  {
    pattern: /main|curry|gravy|masala|dal|thali|entree|platter|seafood|prawn|chicken|paneer/i,
    illustrationUrl: "/images/categories/mains.svg",
    hint: "Simmered curries & house mains",
  },
];

export function resolveCategoryVisual(
  category: string,
  items: readonly BootstrapMenuItem[] = [],
): CategoryVisual {
  const matched = CATEGORY_RULES.find((rule) => rule.pattern.test(category));
  const illustrationUrl = matched?.illustrationUrl ?? "/images/categories/specials.svg";
  const hint = matched?.hint ?? "Chef-curated kitchen selections";

  const firstPhoto = items.find((i) => i.imageUrl?.trim())?.imageUrl?.trim() ?? "";
  return {
    category,
    illustrationUrl,
    dishSampleUrl: firstPhoto,
    hint,
  };
}
