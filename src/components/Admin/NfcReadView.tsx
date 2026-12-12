import React from 'react';
import RedeemTopUpStation, { RedeemTopUpStationProps } from './RedeemTopUpStation';

export type NfcReadViewProps = RedeemTopUpStationProps;

export default function NfcReadView(props: NfcReadViewProps) {
  return <RedeemTopUpStation {...props} />;
}
