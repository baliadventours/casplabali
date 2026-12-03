import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Compass, Sparkles, Calendar, User, MessageCircle } from 'lucide-react';
import { cn } from '../lib/utils';
import { auth } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';

export default function MobileNav() {
  const location = useLocation();
  const path = location.pathname;
  const [user, setUser] = useState<any>(null);

  useEffect(() => {
    return onAuthStateChanged(auth, setUser);
  }, []);

  const navItems = [
    { label: 'Explore', path: '/', icon: Compass },
    { label: 'Inspire', path: '/blog', icon: Sparkles },
    { label: 'Plan', path: '/planner', icon: Calendar },
    { label: 'Chat', icon: MessageCircle, isAction: true },
    { label: 'Account', path: '/customer/dashboard', icon: User },
  ];

  const handleAction = (item: any) => {
    if (item.label === 'Chat') {
      window.dispatchEvent(new CustomEvent('chat:toggle'));
    }
  };

  return (
    <nav aria-label="Mobile bottom navigation" className="fixed bottom-0 left-0 right-0 z-[60] bg-white border-t border-slate-200 flex items-center justify-around h-[68px] px-2 pb-safe md:hidden">
      {navItems.map((item) => {
        const Icon = item.icon;
        const isActive = !item.isAction && (path === item.path || (item.path !== '/' && path.startsWith(item.path!)));
        
        if (item.isAction) {
          return (
            <button
              key={item.label}
              onClick={() => handleAction(item)}
              className="flex flex-col items-center gap-1 min-w-[64px] transition-colors text-slate-600 hover:text-slate-900 cursor-pointer rounded-md py-1"
            >
              <div className="p-1.5 rounded-md transition-colors bg-transparent">
                <Icon className="h-5 w-5" />
              </div>
              <span className="text-[10px] font-semibold uppercase tracking-wider">
                {item.label}
              </span>
            </button>
          );
        }

        // Redirect to login if guest and clicking protected route
        const targetPath = (!user && item.path !== '/' && item.path !== '/blog') ? '/login' : item.path!;
        
        return (
          <Link
            key={item.path}
            to={targetPath}
            className={cn(
              "flex flex-col items-center gap-1 min-w-[64px] transition-colors rounded-md py-1",
              isActive ? "text-slate-950" : "text-slate-600 hover:text-slate-900"
            )}
          >
            <div className={cn(
              "p-1.5 rounded-md transition-colors",
              isActive ? "bg-slate-100 text-primary" : "bg-transparent"
            )}>
              <Icon className="h-5 w-5" />
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wider">
              {item.label}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
