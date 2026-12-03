import { Plane, Instagram, Facebook, Twitter } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSettings } from '../lib/SettingsContext';

export default function Footer() {
  const { settings } = useSettings();
  
  const themeMode = settings?.themeMode || 'default';
  // Custom or fallback directly to Airbnb style for cohesive visual alignment with traveler views
  const styleId = themeMode === 'custom' ? (settings?.sectionStyles?.footer || 'airbnb-classic') : 'airbnb-classic';

  const renderContent = () => {
    switch (styleId) {
      case 'airbnb-classic':
      case 'airbnb-fluid':
      default:
        return (
          <footer className="bg-slate-50 pt-16 pb-24 text-slate-900 border-t border-slate-200 font-sans">
            <div className="container mx-auto px-4 lg:px-8">
               <div className="grid grid-cols-1 md:grid-cols-3 gap-12 pb-12 border-b border-slate-200">
                  <div>
                     <h3 className="font-semibold text-xs text-slate-900 mb-4 uppercase tracking-wider">Destinations</h3>
                     <ul className="space-y-3 text-sm font-medium text-slate-600">
                        <li><Link to="/tours" className="hover:text-slate-950 transition-colors">All Tours & Journeys</Link></li>
                        <li><Link to="/destinations" className="hover:text-slate-950 transition-colors">Explore Regions & Villages</Link></li>
                        <li><Link to="/price-list" className="hover:text-slate-950 transition-colors">Price List & Packages</Link></li>
                     </ul>
                  </div>
                  <div>
                     <h3 className="font-semibold text-xs text-slate-900 mb-4 uppercase tracking-wider">Customer Support</h3>
                     <ul className="space-y-3 text-sm font-medium text-slate-600">
                        <li><Link to="/contact" className="hover:text-slate-950 transition-colors">Help & Contact Center</Link></li>
                        <li><Link to="/track-booking" className="hover:text-slate-950 transition-colors">Track My Booking</Link></li>
                        <li><Link to="/ai-hub" className="hover:text-slate-950 transition-colors">Smart Travel Advisory & FAQ</Link></li>
                     </ul>
                  </div>
                  <div>
                     <h3 className="font-semibold text-xs text-slate-900 mb-4 uppercase tracking-wider">Company</h3>
                     <ul className="space-y-3 text-sm font-medium text-slate-600">
                        <li><Link to="/about" className="hover:text-slate-950 transition-colors">Our Story & Philosophy</Link></li>
                        <li><Link to="/blog" className="hover:text-slate-950 transition-colors">Travel Blog & Journals</Link></li>
                        <li><Link to="/planner" className="hover:text-slate-950 transition-colors">AI Trip Planner</Link></li>
                     </ul>
                  </div>
               </div>
               <div className="pt-8 flex flex-col md:flex-row justify-between items-center gap-6 text-sm font-medium text-slate-600">
                  <div className="flex flex-wrap justify-center md:justify-start gap-3 items-center">
                     <span className="font-semibold text-slate-900">© {new Date().getFullYear()} {settings?.siteName || 'Gorilla ATV Adventure'}.</span>
                     <span className="hidden md:inline text-slate-400">·</span>
                     <Link to="/about" className="hover:underline hover:text-slate-950 transition-colors">About</Link>
                     <span className="text-slate-400">·</span>
                     <Link to="/terms" className="hover:underline hover:text-slate-950 transition-colors">Terms</Link>
                     <span className="text-slate-400">·</span>
                     <Link to="/privacy" className="hover:underline hover:text-slate-950 transition-colors">Privacy Policy</Link>
                     <span className="text-slate-400">·</span>
                     <Link to="/contact" className="hover:underline hover:text-slate-950 transition-colors">Contact</Link>
                     <span className="text-slate-400">·</span>
                     <Link to="/tours" className="hover:underline hover:text-slate-950 transition-colors">Tours</Link>
                  </div>
                  <div className="flex items-center gap-6">
                     <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                        <Plane className="h-4 w-4 text-primary" /> English (UK)
                     </span>
                     <div className="flex gap-4">
                        {settings?.facebookUrl && (
                          <a href={settings.facebookUrl} className="text-slate-600 hover:text-slate-950 transition-colors" target="_blank" rel="noopener noreferrer" aria-label="Facebook">
                            <Facebook className="h-5 w-5" />
                          </a>
                        )}
                        {settings?.instagramUrl && (
                          <a href={settings.instagramUrl} className="text-slate-600 hover:text-slate-950 transition-colors" target="_blank" rel="noopener noreferrer" aria-label="Instagram">
                            <Instagram className="h-5 w-5" />
                          </a>
                        )}
                        {settings?.twitterUrl && (
                          <a href={settings.twitterUrl} className="text-slate-600 hover:text-slate-950 transition-colors" target="_blank" rel="noopener noreferrer" aria-label="Twitter">
                            <Twitter className="h-5 w-5" />
                          </a>
                        )}
                     </div>
                  </div>
               </div>
            </div>
          </footer>
        );
    }
  };

  return renderContent();
}
