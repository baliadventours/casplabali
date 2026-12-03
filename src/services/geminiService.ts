export interface GeneratedTour {
  title: string;
  description: string;
  duration: string;
  highlights: string[];
  inclusions: string[];
  exclusions: string[];
  itinerary: {
    day: number;
    title: string;
    description: string;
  }[];
  importantInfo?: string;
}

export interface GeneratedBlogPost {
  title: string;
  excerpt: string;
  content: string;
  category: string;
  tags: string[];
}

export interface GeneratedItinerary {
  planTitle: string;
  summary: string;
  dailyPlans: {
    day: number;
    title: string;
    activities: {
      time: string;
      title: string;
      description: string;
      type: 'activity' | 'hotel' | 'meal' | 'transport';
    }[];
    accommodationRecommendation: {
      name: string;
      reason: string;
      estimatedPrice: string;
    };
  }[];
  recommendedTours: {
    tourId: string;
    title: string;
    reason: string;
    slug: string;
  }[];
  estimatedTotalBudget: {
    amount: string;
    breakdown: string;
  };
  travelTips: string[];
}

export interface ExtractedBooking {
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerCountry?: string;
  tourTitle: string;
  date: string; // YYYY-MM-DD
  time?: string;
  adults: number;
  children: number;
  totalAmount: number;
  currency: string;
  packageName?: string;
  specialRequirements?: string;
  bookingReference?: string;
  source: 'Klook' | 'Viator' | 'GetYourGuide' | 'Booking.com' | 'Direct' | 'Agent' | 'Walk-In' | string;
  agentName?: string;
  agentAgencyName?: string;
  isWalkIn?: boolean;
  commissionPercent?: number;
  commissionAmount?: number;
  netAmount?: number;
  items?: {
    category: 'tour' | 'activity' | 'meal' | 'rental' | 'merchandise';
    title: string;
    quantity?: number;
    unitPrice?: number;
  }[];
}

export interface GeneratedInventoryItem {
  title: string;
  description: string;
  duration: string;
  inclusions: string[];
}

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs = 30000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('AI request timed out. Please try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function extractBookingFromEmail(emailText: string, apiKey?: string): Promise<ExtractedBooking> {
  const response = await fetchWithTimeout("/api/gemini/extract-booking", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emailText, apiKey })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to extract booking from email");
  }

  return response.json();
}

export async function generateTourData(prompt: string, apiKey?: string): Promise<GeneratedTour> {
  const response = await fetchWithTimeout("/api/gemini/generate-tour", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, apiKey })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to generate tour");
  }

  return response.json();
}

export async function generateInventoryData(
  prompt: string,
  category: string,
  title: string,
  apiKey?: string
): Promise<GeneratedInventoryItem> {
  const response = await fetchWithTimeout("/api/gemini/generate-inventory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, category, title, apiKey })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to generate inventory content");
  }

  return response.json();
}

export async function generateBlogPostData(prompt: string, apiKey?: string): Promise<GeneratedBlogPost> {
  const response = await fetchWithTimeout("/api/gemini/generate-blog", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt, apiKey })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to generate blog post");
  }

  return response.json();
}

export async function generateItinerary(userData: any, apiKey?: string): Promise<GeneratedItinerary> {
  const response = await fetchWithTimeout("/api/gemini/generate-itinerary", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userData, apiKey })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to generate itinerary");
  }

  return response.json();
}

export async function getChatResponse(
  messages: { role: 'user' | 'model'; parts: string }[],
  context: { tours: any[] },
  apiKey?: string
): Promise<string> {
  const response = await fetchWithTimeout("/api/chatbot", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages, origin: window.location.origin })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || "Failed to get chat response");
  }

  const data = await response.json();
  return data.text || "I'm sorry, I couldn't process your request.";
}

