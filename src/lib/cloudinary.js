// MAX_IMAGE_SIZE: Resize image before upload to stay within Cloudinary free plan limits.
// Free plan: 25 GB storage, 25 GB bandwidth/month. Keeping images small saves both.
const MAX_WIDTH = 800;   // px - enough for checklist attachments
const MAX_HEIGHT = 800;  // px
const JPEG_QUALITY = 0.7; // 70% quality — good visual, ~3-5x smaller file size

/**
 * Compresses and resizes an image File/Blob before uploading.
 * Returns a Blob ready for upload.
 */
function compressImage(file) {
  return new Promise((resolve) => {
    // If not an image type, skip compression
    if (!file.type.startsWith('image/')) {
      resolve(file);
      return;
    }

    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);

      let { width, height } = img;

      // Scale down proportionally
      if (width > MAX_WIDTH || height > MAX_HEIGHT) {
        const ratio = Math.min(MAX_WIDTH / width, MAX_HEIGHT / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);

      canvas.toBlob(
        (blob) => resolve(blob || file),
        'image/jpeg',
        JPEG_QUALITY
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file); // fallback: upload original
    };
    img.src = objectUrl;
  });
}

export const uploadImageToCloudinary = async (file) => {
  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || 'mieiuhpi';
  const uploadPreset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || 'Checklist';
  const url = `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`;

  // Compress before upload to minimize storage + bandwidth usage
  const compressed = await compressImage(file);

  const formData = new FormData();
  formData.append('file', compressed, file.name || 'upload.jpg');
  formData.append('upload_preset', uploadPreset);
  // Cloudinary-side transformations: strip metadata, auto quality & format
  formData.append('quality', 'auto:low');
  formData.append('fetch_format', 'auto');

  try {
    const response = await fetch(url, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      throw new Error(`Upload failed: ${response.statusText}`);
    }

    const data = await response.json();
    return data.secure_url;
  } catch (error) {
    console.error('Error uploading image to Cloudinary:', error);
    throw error;
  }
};
