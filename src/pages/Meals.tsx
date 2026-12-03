import React from 'react';
import { Utensils } from 'lucide-react';
import CatalogProductView from '../components/CatalogProductView';

export default function Meals() {
  return (
    <CatalogProductView
      collectionName="meals"
      checkoutPrefix="meal"
      eyebrow="Culinary & Beach Club Dining"
      heading="Meals & Dining Packages"
      subheading="Reserve beachfront set menus, seafood BBQs, floating breakfasts, and curated dining packages with dietary options."
      emptyTitle="No Meal Packages Available Yet"
      ctaLabel="Select Menu"
      icon={Utensils}
    />
  );
}
