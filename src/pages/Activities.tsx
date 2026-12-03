import React from 'react';
import { Compass } from 'lucide-react';
import CatalogProductView from '../components/CatalogProductView';

export default function Activities() {
  return (
    <CatalogProductView
      collectionName="activities"
      checkoutPrefix="activity"
      eyebrow="Island & Water Experiences"
      heading="Activities & Excursions"
      subheading="Book guided water sports, island safaris, snorkeling, and outdoor activities with flexible time slots and package options."
      emptyTitle="No Activities Available Yet"
      ctaLabel="Select Package"
      icon={Compass}
    />
  );
}
