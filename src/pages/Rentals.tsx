import React from 'react';
import { Bike } from 'lucide-react';
import CatalogProductView from '../components/CatalogProductView';

export default function Rentals() {
  return (
    <CatalogProductView
      collectionName="rentals"
      checkoutPrefix="rental"
      eyebrow="Fleet & Adventure Gear"
      heading="Rentals & Equipment"
      subheading="Rent scooters, ATVs, surfboards, e-bikes, and island gear with hourly, daily, or multi-unit tiered package rates."
      emptyTitle="No Rental Equipment Listed Yet"
      ctaLabel="Select Rental"
      icon={Bike}
    />
  );
}
