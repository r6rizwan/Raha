const FoodSpot = require('../models/FoodSpot');
const { getPhotoMedia, getPlaceDetails } = require('../utils/placesClient');

function foodQuery(req) {
  const query = { city: req.query.city, isActive: true };
  if (req.query.cuisine) query.cuisineTypes = req.query.cuisine;
  return query;
}

function proxyPhotoUrl(req, photoName) {
  const host = req.get('host');
  const protocol = req.get('x-forwarded-proto') || req.protocol;
  return `${protocol}://${host}/api/food/photo?name=${encodeURIComponent(photoName)}`;
}

function placeIdFromPhotoName(photoName) {
  const match = /^places\/([^/]+)\/photos\//.exec(photoName || '');
  return match?.[1] || null;
}

function sendPhoto(res, media) {
  res.set('Content-Type', media.contentType);
  res.set('Cache-Control', media.cacheControl);
  res.send(media.buffer);
}

function serializeSpot(req, spotDoc) {
  const spot = spotDoc.toObject();
  const rawPhotos = Array.isArray(spot.rawGooglePlace?.photos)
    ? spot.rawGooglePlace.photos
    : [];
  const proxyPhotos = rawPhotos
    .map((photo) => photo?.name)
    .filter(Boolean)
    .slice(0, 3)
    .map((photoName) => proxyPhotoUrl(req, photoName));

  if (proxyPhotos.length > 0) {
    spot.photos = proxyPhotos;
  }

  delete spot.rawGooglePlace;
  delete spot.__v;
  return spot;
}

exports.listFood = async (req, res, next) => {
  try {
    const page = Math.max(Number(req.query.page || 1), 1);
    const limit = Math.min(Number(req.query.limit || 10), 50);
    const baseQuery = foodQuery(req);
    const liveQuery = { ...baseQuery, source: { $in: ['google_places', 'manual'] } };
    const liveTotal = await FoodSpot.countDocuments(liveQuery);
    const query = liveTotal > 0 ? liveQuery : baseQuery;
    const [spots, total] = await Promise.all([
      FoodSpot.find(query).sort({ source: 1, rating: -1 }).skip((page - 1) * limit).limit(limit),
      FoodSpot.countDocuments(query),
    ]);
    res.json({
      success: true,
      data: { spots: spots.map((spot) => serializeSpot(req, spot)), total, page },
    });
  } catch (err) {
    next(err);
  }
};

exports.getFoodSpot = async (req, res, next) => {
  try {
    const spot = await FoodSpot.findById(req.params.id).select('-__v');
    if (!spot) return res.status(404).json({ success: false, error: 'Food spot not found' });
    res.json({ success: true, data: serializeSpot(req, spot) });
  } catch (err) {
    next(err);
  }
};

exports.getFoodPlaceDetails = async (req, res, next) => {
  try {
    const spot = await FoodSpot.findById(req.params.id).select('-__v');
    if (!spot) return res.status(404).json({ success: false, error: 'Food spot not found' });
    const place = await getPlaceDetails(spot.googlePlaceId);
    const host = req.get('host');
    const protocol = req.get('x-forwarded-proto') || req.protocol;
    const placeWithProxyPhotos = place == null
      ? null
      : {
          ...place,
          photoNames: place.photoNames.map(
            (photoName) =>
              `${protocol}://${host}/api/food/photo?name=${encodeURIComponent(photoName)}`,
          ),
        };
    res.json({ success: true, data: { spot: serializeSpot(req, spot), place: placeWithProxyPhotos } });
  } catch (err) {
    next(err);
  }
};

exports.getFoodPhoto = async (req, res, next) => {
  try {
    const photoName = req.query.name;
    if (!photoName) {
      return res.status(400).json({ success: false, error: 'Photo name is required' });
    }
    try {
      return sendPhoto(res, await getPhotoMedia(photoName));
    } catch (err) {
      if (err.googleStatusCode !== 400) throw err;
      const placeId = placeIdFromPhotoName(photoName);
      const place = await getPlaceDetails(placeId);
      const freshPhotoName = place?.photoNames?.[0];
      if (!freshPhotoName) throw err;
      return sendPhoto(res, await getPhotoMedia(freshPhotoName));
    }
  } catch (err) {
    next(err);
  }
};
