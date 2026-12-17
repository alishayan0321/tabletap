/**
 * TableTap menu data: categories, the 18 menu items and the modifier groups with their prices.
 * Exports MENU_CATEGORIES, MENU_ITEMS, MODIFIER_GROUPS, getMenuItemById, getModifierGroup
 * and getDefaultModifiers. Never touches the DOM, storage or network; imports nothing.
 */

export const MENU_CATEGORIES = ["Espresso & Hot Coffee", "Cold Drinks & Shakes", "Mains & Bites", "Desserts & Sides"];

export const MENU_ITEMS = [
  {
    id: "flat-white",
    name: "Flat White",
    category: "Espresso & Hot Coffee",
    price: 450,
    description: "Velvety double espresso with silky steamed milk.",
    tags: ["Chef Pick"],
    prepMinutes: 4,
    modifierGroups: ["size", "milk"]
  },
  {
    id: "spanish-latte",
    name: "Spanish Latte",
    category: "Espresso & Hot Coffee",
    price: 550,
    description: "Bold espresso with condensed milk and a caramel-sweet finish.",
    tags: [],
    prepMinutes: 5,
    modifierGroups: ["size", "milk"]
  },
  {
    id: "americano",
    name: "Americano",
    category: "Espresso & Hot Coffee",
    price: 380,
    description: "Double shot of espresso topped up with hot water.",
    tags: [],
    prepMinutes: 3,
    modifierGroups: ["size"]
  },
  {
    id: "double-espresso",
    name: "Double Espresso",
    category: "Espresso & Hot Coffee",
    price: 320,
    description: "Two rich shots of pure espresso, dark and intense.",
    tags: [],
    prepMinutes: 2,
    modifierGroups: []
  },
  {
    id: "caramel-cortado",
    name: "Caramel Cortado",
    category: "Espresso & Hot Coffee",
    price: 480,
    description: "Equal parts espresso and milk with a caramel swirl.",
    tags: [],
    prepMinutes: 4,
    modifierGroups: ["milk"]
  },
  {
    id: "iced-hazelnut-latte",
    name: "Iced Hazelnut Latte",
    category: "Cold Drinks & Shakes",
    price: 620,
    description: "Chilled espresso, hazelnut syrup and cold milk over ice.",
    tags: ["Iced"],
    prepMinutes: 5,
    modifierGroups: ["size", "milk"]
  },
  {
    id: "mint-lemonade",
    name: "Mint Lemonade",
    category: "Cold Drinks & Shakes",
    price: 350,
    description: "Fresh lemon shaken with mint and soda over ice.",
    tags: ["Iced", "Veg"],
    prepMinutes: 4,
    modifierGroups: ["size"]
  },
  {
    id: "peach-iced-tea",
    name: "Peach Iced Tea",
    category: "Cold Drinks & Shakes",
    price: 380,
    description: "Black tea brewed fresh then chilled with peach.",
    tags: ["Iced", "Veg"],
    prepMinutes: 4,
    modifierGroups: ["size"]
  },
  {
    id: "biscoff-shake",
    name: "Biscoff Shake",
    category: "Cold Drinks & Shakes",
    price: 690,
    description: "Blended ice cream with Biscoff spread and crunchy crumbs.",
    tags: ["Chef Pick"],
    prepMinutes: 6,
    modifierGroups: ["size"]
  },
  {
    id: "smash-beef-burger",
    name: "Smash Beef Burger",
    category: "Mains & Bites",
    price: 990,
    description: "Two smashed beef patties with cheese and house sauce.",
    tags: ["Chef Pick"],
    prepMinutes: 12,
    modifierGroups: ["spice"]
  },
  {
    id: "chicken-slider-trio",
    name: "Chicken Slider Trio",
    category: "Mains & Bites",
    price: 890,
    description: "Three mini fried-chicken sliders with pickles.",
    tags: ["Spicy"],
    prepMinutes: 10,
    modifierGroups: ["spice"]
  },
  {
    id: "alfredo-pasta",
    name: "Alfredo Pasta",
    category: "Mains & Bites",
    price: 1050,
    description: "Fettuccine tossed in creamy parmesan Alfredo sauce.",
    tags: [],
    prepMinutes: 14,
    modifierGroups: []
  },
  {
    id: "loaded-peri-fries",
    name: "Loaded Peri Fries",
    category: "Mains & Bites",
    price: 590,
    description: "Crispy fries loaded with melted cheese and peri sauce.",
    tags: ["Spicy"],
    prepMinutes: 9,
    modifierGroups: ["spice"]
  },
  {
    id: "club-sandwich",
    name: "Club Sandwich",
    category: "Mains & Bites",
    price: 750,
    description: "Triple-decker toasted sandwich with chicken and egg.",
    tags: [],
    prepMinutes: 10,
    modifierGroups: []
  },
  {
    id: "basque-cheesecake",
    name: "Basque Cheesecake",
    category: "Desserts & Sides",
    price: 650,
    description: "Burnt-top baked cheesecake, creamy in the middle.",
    tags: ["Veg", "Chef Pick"],
    prepMinutes: 3,
    modifierGroups: []
  },
  {
    id: "cookie-skillet",
    name: "Cookie Skillet",
    category: "Desserts & Sides",
    price: 590,
    description: "Warm chocolate chip cookie baked in a skillet with ice cream.",
    tags: [],
    prepMinutes: 12,
    modifierGroups: []
  },
  {
    id: "garlic-herb-butter-bread",
    name: "Garlic Herb Butter Bread",
    category: "Desserts & Sides",
    price: 320,
    description: "Toasted sourdough brushed with garlic herb butter.",
    tags: ["Veg"],
    prepMinutes: 6,
    modifierGroups: []
  },
  {
    id: "tiramisu-cup",
    name: "Tiramisu Cup",
    category: "Desserts & Sides",
    price: 550,
    description: "Coffee-soaked ladyfingers layered with mascarpone cream.",
    tags: [],
    prepMinutes: 3,
    modifierGroups: []
  }
];

export const MODIFIER_GROUPS = {
  size: { id: "size", name: "Size", options: [{ name: "Regular", priceDelta: 0 }, { name: "Large", priceDelta: 120 }] },
  milk: { id: "milk", name: "Milk", options: [{ name: "Regular", priceDelta: 0 }, { name: "Oat", priceDelta: 150 }] },
  spice: { id: "spice", name: "Spice", options: [{ name: "Mild", priceDelta: 0 }, { name: "Medium", priceDelta: 0 }, { name: "Hot", priceDelta: 0 }] }
};

/**
 * Looks up a menu item by its exact ID (for example "flat-white").
 * Only strings are accepted; unknown IDs and prototype names such as "__proto__" return null.
 */
export function getMenuItemById(itemId) {
  if (typeof itemId !== "string") return null;
  for (const item of MENU_ITEMS) {
    if (item.id === itemId) return item;
  }
  return null;
}

/**
 * Looks up a modifier group by its own key in MODIFIER_GROUPS ("size", "milk" or "spice").
 * Uses hasOwnProperty so prototype names such as "__proto__" or "constructor" return null.
 */
export function getModifierGroup(groupId) {
  if (typeof groupId !== "string") return null;
  if (Object.prototype.hasOwnProperty.call(MODIFIER_GROUPS, groupId)) {
    return MODIFIER_GROUPS[groupId];
  }
  return null;
}

/**
 * Returns the default modifier choices for an item so forms and carts start from a valid selection.
 * Accepts a menu item object or an item ID string; unknown items give []. Entries follow the item's
 * modifierGroups order as { group, choice, priceDelta }, where the choice is each group's first option.
 */
export function getDefaultModifiers(itemOrId) {
  let item = null;
  if (typeof itemOrId === "string") {
    item = getMenuItemById(itemOrId);
  } else if (itemOrId !== null && typeof itemOrId === "object" && Array.isArray(itemOrId.modifierGroups)) {
    item = itemOrId;
  }
  if (item === null) return [];
  const defaults = [];
  for (const groupId of item.modifierGroups) {
    const group = getModifierGroup(groupId);
    if (group === null) continue;
    if (!Array.isArray(group.options) || group.options.length === 0) continue;
    const firstOption = group.options[0];
    defaults.push({ group: group.id, choice: firstOption.name, priceDelta: firstOption.priceDelta });
  }
  return defaults;
}
