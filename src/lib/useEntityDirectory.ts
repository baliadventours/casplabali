import { useEffect, useMemo, useState } from 'react';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import { db } from './firebase';
import { AgentProfile, Booking, Guide, Tour, UserProfile } from '../types';
import { EntitySearchOption } from '../components/Admin/EntitySearchCombobox';
import { resolveCustomerIdFromBooking } from '../plugins/PluginContext';

export interface DirectoryCustomer {
  id: string;
  customerId: string;
  fullName: string;
  email: string;
  phone: string;
  country: string;
  lockedAgentId?: string;
  lockedAgentName?: string;
}

export interface DirectorySupplier {
  id: string;
  name: string;
  companyName?: string;
  email?: string;
  phone?: string;
  source: 'user' | 'vendor_bill' | 'tour';
}

export interface UseEntityDirectoryOptions {
  customers?: boolean;
  agents?: boolean;
  suppliers?: boolean;
  guides?: boolean;
  tours?: boolean;
  enabled?: boolean;
}

/**
 * Shared real-time directory hook that loads existing Customers, Agents, Suppliers/Vendors,
 * Guides, and Tours from Firestore so any page or modal can offer instant search & autofill.
 */
export function useEntityDirectory(opts: UseEntityDirectoryOptions) {
  const {
    customers: loadCustomers = false,
    agents: loadAgents = false,
    suppliers: loadSuppliers = false,
    guides: loadGuides = false,
    tours: loadTours = false,
    enabled = true,
  } = opts;

  const [crmContacts, setCrmContacts] = useState<any[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [agentDocs, setAgentDocs] = useState<AgentProfile[]>([]);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [tours, setTours] = useState<Tour[]>([]);
  const [bills, setBills] = useState<any[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const unsubs: Array<() => void> = [];

    if (loadCustomers) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'crm_contacts'), limit(500)),
          (snap) => setCrmContacts(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
          () => {}
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'bookings'), limit(500)),
          (snap) => setBookings(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Booking))),
          () => {}
        )
      );
    }

    if (loadAgents) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'agents'), limit(300)),
          (snap) => setAgentDocs(snap.docs.map((d) => ({ id: d.id, ...d.data() } as AgentProfile))),
          () => {}
        )
      );
    }

    if (loadAgents || loadSuppliers) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(400)),
          (snap) => setUsers(snap.docs.map((d) => ({ uid: d.id, ...d.data() } as UserProfile))),
          () => {}
        )
      );
    }

    if (loadSuppliers) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'accounting_bills'), limit(300)),
          (snap) => setBills(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
          () => {}
        )
      );
    }

    if (loadGuides) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'guides'), limit(200)),
          (snap) => setGuides(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Guide))),
          () => {}
        )
      );
    }

    if (loadTours || loadSuppliers) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'tours'), limit(300)),
          (snap) => setTours(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Tour))),
          () => {}
        )
      );
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [enabled, loadCustomers, loadAgents, loadSuppliers, loadGuides, loadTours]);

  const customers = useMemo<DirectoryCustomer[]>(() => {
    const map = new Map<string, DirectoryCustomer>();

    crmContacts.forEach((c) => {
      const fullName = String(c.fullName || c.guestName || c.name || '').trim();
      if (!fullName) return;
      const cid = String(c.customerId || c.id || '').trim();
      const key = (c.email || c.phone || cid || fullName).toLowerCase().trim();
      map.set(key, {
        id: c.id,
        customerId: cid,
        fullName,
        email: String(c.email || c.guestEmail || ''),
        phone: String(c.phone || c.guestPhone || c.whatsapp || ''),
        country: String(c.country || c.nationality || ''),
        lockedAgentId: c.lockedAgentId || c.agentId || undefined,
        lockedAgentName: c.lockedAgentName || c.agentName || undefined,
      });
    });

    bookings.forEach((b) => {
      const fullName = String(b.customerData?.fullName || '').trim();
      if (!fullName || /^walk-in guest$/i.test(fullName)) return;
      const cid = b.customerId || resolveCustomerIdFromBooking(b);
      const email = String(b.customerData?.email || '');
      const phone = String(b.customerData?.phone || '');
      const key = (email || phone || cid || fullName).toLowerCase().trim();
      const existing = map.get(key);
      const hasAgent = Boolean(
        !b.isWalkIn && (b.agentId || (b.agentName && !/^ota\s*-/i.test(b.agentName)))
      );
      if (!existing) {
        map.set(key, {
          id: cid || b.id,
          customerId: cid,
          fullName,
          email,
          phone,
          country: String(b.customerData?.country || b.customerData?.nationality || ''),
          lockedAgentId: hasAgent ? b.agentId : undefined,
          lockedAgentName: hasAgent ? b.agentName : undefined,
        });
      } else if (hasAgent && !existing.lockedAgentName) {
        existing.lockedAgentId = b.agentId;
        existing.lockedAgentName = b.agentName;
      }
    });

    return Array.from(map.values()).sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
  }, [crmContacts, bookings]);

  const agents = useMemo<AgentProfile[]>(() => {
    const map = new Map<string, AgentProfile>();
    agentDocs.forEach((a) => {
      if (!a.name) return;
      map.set(a.name.trim().toLowerCase(), a);
    });
    users
      .filter((u) => u.role === 'agent')
      .forEach((u) => {
        const name = (u.displayName || u.companyName || u.email || '').trim();
        if (!name) return;
        const key = name.toLowerCase();
        if (!map.has(key)) {
          map.set(key, {
            id: u.uid,
            name,
            agencyName: u.companyName || '',
            email: u.email || '',
            phone: u.phoneNumber || '',
            commissionRate: Number(u.commissionRate || 15),
            status: u.status === 'suspended' ? 'inactive' : 'active',
          });
        }
      });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [agentDocs, users]);

  const suppliers = useMemo<DirectorySupplier[]>(() => {
    const map = new Map<string, DirectorySupplier>();
    users
      .filter((u) => u.role === 'supplier')
      .forEach((u) => {
        const name = (u.companyName || u.displayName || u.email || '').trim();
        if (!name) return;
        map.set(name.toLowerCase(), {
          id: u.uid,
          name,
          companyName: u.companyName,
          email: u.publicEmail || u.email,
          phone: u.phoneNumber,
          source: 'user',
        });
      });

    tours.forEach((t) => {
      const name = String(t.supplierName || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          id: t.supplierId || `tour-sup-${key}`,
          name,
          email: t.supplierEmail,
          source: 'tour',
        });
      }
    });

    bills.forEach((b) => {
      if (b.vendorCategory === 'Agent Commission' || b.agentId) return;
      const name = String(b.vendorName || '').trim();
      if (!name) return;
      const key = name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          id: `vendor-${key}`,
          name,
          source: 'vendor_bill',
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }, [users, tours, bills]);

  const customerOptions = useMemo<EntitySearchOption[]>(
    () =>
      customers.map((c) => ({
        id: c.customerId || c.id,
        label: c.fullName,
        category: c.lockedAgentName ? `Agent: ${c.lockedAgentName}` : 'Customer',
        sublabel: [c.phone, c.email].filter(Boolean).join(' · ') || c.customerId,
        meta: c.country || undefined,
        keywords: `${c.customerId} ${c.fullName} ${c.phone} ${c.email} ${c.country} ${c.lockedAgentName || ''}`,
        data: c,
      })),
    [customers]
  );

  const agentOptions = useMemo<EntitySearchOption[]>(
    () =>
      agents.map((a) => ({
        id: a.id,
        label: a.name,
        category: a.agencyName || 'Agent',
        sublabel: [a.phone, a.email].filter(Boolean).join(' · ') || undefined,
        meta: a.commissionRate ? `${a.commissionRate}%` : undefined,
        keywords: `${a.name} ${a.agencyName || ''} ${a.phone || ''} ${a.email || ''}`,
        data: a,
      })),
    [agents]
  );

  const supplierOptions = useMemo<EntitySearchOption[]>(
    () =>
      suppliers.map((s) => ({
        id: s.id,
        label: s.name,
        category: 'Supplier',
        sublabel: [s.email, s.phone].filter(Boolean).join(' · ') || undefined,
        keywords: `${s.name} ${s.companyName || ''} ${s.email || ''} ${s.phone || ''}`,
        data: s,
      })),
    [suppliers]
  );

  const guideOptions = useMemo<EntitySearchOption[]>(
    () =>
      guides.map((g) => ({
        id: g.id,
        label: g.name,
        category: g.isActive === false ? 'Inactive Guide' : 'Guide / Driver',
        sublabel: g.whatsapp ? `+${g.whatsapp}` : undefined,
        keywords: `${g.name} ${g.whatsapp || ''}`,
        data: g,
      })),
    [guides]
  );

  const tourOptions = useMemo<EntitySearchOption[]>(
    () =>
      tours.map((t) => ({
        id: t.id,
        label: t.title,
        category: t.supplierName || 'Tour',
        sublabel: [t.location, t.duration].filter(Boolean).join(' · ') || undefined,
        keywords: `${t.title} ${t.location || ''} ${t.supplierName || ''}`,
        data: t,
      })),
    [tours]
  );

  return {
    customers,
    agents,
    suppliers,
    guides,
    tours,
    customerOptions,
    agentOptions,
    supplierOptions,
    guideOptions,
    tourOptions,
  };
}
