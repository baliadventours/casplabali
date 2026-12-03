import React from 'react';
import { ShoppingBag } from 'lucide-react';
import CatalogProductView from '../components/CatalogProductView';

export default function MerchandisePage() {
  return (
    <CatalogProductView
      collectionName="merchandise"
      checkoutPrefix="merch"
      eyebrow="Official Resort & Tour Store"
      heading="Merchandise & Souvenirs"
      subheading="Order official resort apparel, rashguards, accessories, and gift packages for venue pickup or hotel delivery."
      emptyTitle="No Merchandise Listed Yet"
      ctaLabel="Select Option"
      icon={ShoppingBag}
    />
  );
}
