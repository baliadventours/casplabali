/**
 * Service to handle image uploads to Convex File Storage with built-in client-side WebP
 * conversion, Worker proxy upload (/api/upload), direct Convex _storage upload,
 * and Convex `uploads` table fallback.
 */
import { collection, addDoc } from 'firebase/firestore';
import { db, auth } from './firebase';
import {
  convexRefs,
  getConvexReactClient,
  getStoredSessionToken,
  isConvexConfigured,
} from './convexClient';

function fileToDataUrl(file: File, timeoutMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('FileReader timed out')), timeoutMs);
    const reader = new FileReader();
    reader.onload = () => {
      clearTimeout(timer);
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result);
      } else {
        reject(new Error('Empty FileReader result'));
      }
    };
    reader.onerror = () => {
      clearTimeout(timer);
      reject(new Error('FileReader error'));
    };
    reader.readAsDataURL(file);
  });
}

async function optimizeAndConvertToWebP(
  file: File, 
  maxWidth = 1280, 
  maxHeight = 960, 
  quality = 0.76
): Promise<File> {
  if (typeof window === 'undefined' || !window.HTMLCanvasElement || !file.type.startsWith('image/')) {
    return file;
  }

  if (file.type === 'image/svg+xml') {
    return file;
  }

  const conversionPromise = new Promise<File>((resolve) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        let width = img.width || 800;
        let height = img.height || 600;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }
        if (height > maxHeight) {
          width = Math.round((width * maxHeight) / height);
          height = maxHeight;
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(file);
          return;
        }

        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve(file);
              return;
            }

            const baseName = file.name.replace(/\.[^/.]+$/, "");
            const optimizedName = `${baseName}_optimized.webp`;

            const optimizedFile = new File([blob], optimizedName, {
              type: 'image/webp',
              lastModified: Date.now(),
            });

            resolve(optimizedFile.size < file.size ? optimizedFile : file);
          },
          'image/webp',
          quality
        );
      };
      
      img.onerror = () => resolve(file);
      img.src = event.target?.result as string;
    };
    
    reader.onerror = () => resolve(file);
    reader.readAsDataURL(file);
  });

  return Promise.race([
    conversionPromise,
    new Promise<File>((resolve) => setTimeout(() => resolve(file), 4000))
  ]);
}

export async function uploadImage(file: File): Promise<string> {
  let fileToUpload = file;
  try {
    fileToUpload = await optimizeAndConvertToWebP(file);
  } catch (optError) {
    console.warn('[Image Converter] Optimization skipped, uploading original file:', optError);
  }

  // 1. Primary path: Server Firebase Upload Proxy (/api/upload) with 12s timeout
  try {
    const formData = new FormData();
    formData.append('image', fileToUpload);

    const headers: Record<string, string> = {};
    if (auth?.currentUser) {
      try {
        const token = await Promise.race([
          auth.currentUser.getIdToken(),
          new Promise<string>((_, rej) => setTimeout(() => rej(new Error('token timeout')), 2000))
        ]);
        if (token) headers['Authorization'] = `Bearer ${token}`;
      } catch (e) {
        // Proceed without token
      }
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    const response = await fetch('/api/upload', {
      method: 'POST',
      headers,
      body: formData,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (response.ok) {
      const data = await response.json();
      if (data.success && data.url) {
        console.log('[Convex Upload Proxy] Upload successful! URL:', data.url);
        return data.url;
      }
    }
  } catch (proxyError: any) {
    console.warn('[Convex Upload Proxy] Server upload warning, trying direct Convex Storage upload:', proxyError?.message || proxyError);
  }

  // 2. Direct Convex File Storage upload (`_storage` + `uploads_meta`) when authenticated
  if (isConvexConfigured() && auth?.currentUser) {
    try {
      const client = getConvexReactClient();
      const sessionToken = getStoredSessionToken();
      if (client) {
        const uploadUrl = (await client.mutation(convexRefs.generateUploadUrl, {
          ...(sessionToken ? { sessionToken } : {}),
        })) as string;
        const uploadResp = await fetch(uploadUrl, {
          method: 'POST',
          headers: { 'Content-Type': fileToUpload.type || 'image/webp' },
          body: fileToUpload,
        });
        if (uploadResp.ok) {
          const { storageId } = (await uploadResp.json()) as { storageId: string };
          const docId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
          const saved = (await client.mutation(convexRefs.saveUploadMetadata, {
            docId,
            storageId,
            name: fileToUpload.name || 'upload.webp',
            mimetype: fileToUpload.type || 'image/webp',
            size: fileToUpload.size,
            ...(sessionToken ? { sessionToken } : {}),
          })) as { url?: string };
          if (saved?.url) {
            console.log('[Convex Storage] Direct upload successful! URL:', saved.url);
            return saved.url;
          }
        }
      }
    } catch (convexStorageErr) {
      console.warn('[Convex Storage] Direct upload skipped, trying Convex uploads collection:', convexStorageErr);
    }
  }

  // 3. Tertiary path: Direct Convex `uploads` table fallback
  const dataUrl = await fileToDataUrl(fileToUpload);
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl;

  if (base64.length < 900000) {
    try {
      const docRef = await Promise.race([
        addDoc(collection(db, 'uploads'), {
          name: fileToUpload.name,
          mimetype: fileToUpload.type || 'image/webp',
          base64,
          createdAt: new Date().toISOString(),
        }),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('Convex direct upload timeout')), 6000))
      ]);
      if (docRef?.id) {
        const url = `/api/uploads/${docRef.id}`;
        console.log('[Convex Uploads] Saved to Convex uploads table:', url);
        return url;
      }
    } catch (directErr) {
      console.warn('[Convex Uploads] Direct table upload skipped, using inline data URL:', directErr);
    }
  }

  // 4. Final fallback: Return optimized WebP data URL directly
  return dataUrl;
}


