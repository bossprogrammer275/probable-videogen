const fs = require('fs');
const path = require('path');
const { db, DB_ID } = require('../lib/appwrite');

/**
 * Generic round-robin key rotator.
 * Optimized for performance: Loads keys into memory on startup and syncs changes to Appwrite asynchronously.
 */
class KeyRotator {
  constructor(keysPath, serviceName = 'Unknown', forceLocal = false) {
    this.keysPath = keysPath;
    this.serviceName = serviceName;
    this.keys = [];
    this.currentIndex = 0;
    this.useDb = process.env.USE_APPWRITE_KEYS === 'true' && !forceLocal;
    this.isInitialized = false;

    // Trigger initial load (Async)
    this.initialize();
  }

  async initialize(retries = 3) {
    if (this.isInitialized) return;
    
    try {
      if (this.useDb) {
        const { Query } = require('node-appwrite');
        const response = await db.listDocuments(DB_ID, 'api_keys', [
          Query.equal('service', this.serviceName),
          Query.limit(5000)
        ]);
        this.keys = response.documents.map(doc => ({
          id: doc.$id,
          key: doc.key,
          credits: doc.credits || 0
        }));
        console.log(`[KeyRotator:${this.serviceName}] Cloud-Sync: Loaded ${this.keys.length} keys from Appwrite.`);
      } else {
        // Local Fallback (For Groq or if DB sync is disabled)
        if (fs.existsSync(this.keysPath)) {
          const data = JSON.parse(fs.readFileSync(this.keysPath, 'utf8'));
          this.keys = Array.isArray(data) ? data.map(k => typeof k === 'string' ? { key: k, credits: 400 } : k) : [];
          console.log(`[KeyRotator:${this.serviceName}] Local: Loaded ${this.keys.length} keys from JSON.`);
        }
      }
      this.isInitialized = true;
    } catch (error) {
      console.error(`[KeyRotator:${this.serviceName}] Init Error (Retries left: ${retries}):`, error.message);
      if (retries > 0) {
        await new Promise(r => setTimeout(r, 2000));
        return this.initialize(retries - 1);
      }
      this.keys = [];
    }
  }

  async getNextKey(requiredCredits = 0) {
    if (!this.isInitialized) await this.initialize();

    if (this.keys.length === 0) {
      throw new Error(`[KeyRotator:${this.serviceName}] No API keys available.`);
    }

    let foundIndex = -1;
    let startIndex = this.currentIndex >= this.keys.length ? 0 : this.currentIndex;

    for (let i = 0; i < this.keys.length; i++) {
      let idx = (startIndex + i) % this.keys.length;
      let k = this.keys[idx];
      
      // Groq keys don't have credits, so we allow them as long as we need a Groq key
      if (this.serviceName === 'Groq' || k.credits >= requiredCredits) {
        foundIndex = idx;
        break;
      }
    }

    if (foundIndex === -1) {
      throw new Error(`[KeyRotator:${this.serviceName}] Out of credits (needed ${requiredCredits}).`);
    }

    this.currentIndex = (foundIndex + 1) % this.keys.length;
    const selected = this.keys[foundIndex];
    console.log(`[KeyRotator:${this.serviceName}] Using key ${selected.key.substring(0, 10)}...`);
    return selected.key;
  }

  /**
   * Selects the POOREST key that still has enough credits.
   * This drains smaller balances first and keeps the "richest" keys for longer videos.
   */
  async getRichestKey(requiredCredits = 0) {
    if (!this.isInitialized) await this.initialize();

    if (this.keys.length === 0) {
      throw new Error(`[KeyRotator:${this.serviceName}] No API keys available.`);
    }

    if (this.serviceName === 'Groq') {
      return this.getNextKey();
    }

    // Sort by credits ASCENDING (lowest sufficient first)
    const validKeys = this.keys
      .filter(k => k.credits >= requiredCredits)
      .sort((a, b) => a.credits - b.credits);

    if (validKeys.length === 0) {
      throw new Error(`[KeyRotator:${this.serviceName}] Out of credits (needed ${requiredCredits}).`);
    }

    const selected = validKeys[0];
    console.log(`[KeyRotator:${this.serviceName}] Selected lowest sufficient key ${selected.key.substring(0, 10)}... with ${selected.credits} credits.`);
    return selected.key;
  }

  async refreshBalances() {
    this.isInitialized = false;
    await this.initialize();
    console.log(`[KeyRotator:${this.serviceName}] Credit balances refreshed.`);
  }

  async deductCredits(apiKey, amount) {
    const keyObj = this.keys.find(k => k.key === apiKey);
    if (!keyObj) return;

    // Update Memory immediately
    if (keyObj.credits !== undefined) {
      keyObj.credits = Math.max(0, keyObj.credits - amount);
      console.log(`[KeyRotator:${this.serviceName}] Deducted ${amount}. Balance: ${keyObj.credits}`);

      // Sync to Appwrite (Non-blocking)
      if (this.useDb && keyObj.id) {
        db.updateDocument(DB_ID, 'api_keys', keyObj.id, { credits: keyObj.credits })
          .catch(e => console.error(`[KeyRotator] DB Sync failed:`, e.message));
      }
    }
  }

  async setCredits(apiKey, amount) {
    const keyObj = this.keys.find(k => k.key === apiKey);
    if (!keyObj) return;

    keyObj.credits = amount;
    if (this.useDb && keyObj.id) {
      db.updateDocument(DB_ID, 'api_keys', keyObj.id, { credits: amount })
        .catch(e => console.error(`[KeyRotator] DB Sync failed:`, e.message));
    }
  }

  async deleteUsedKey(keyToDelete) {
    const keyObj = this.keys.find(k => k.key === keyToDelete);
    if (!keyObj) return;

    // Update Memory immediately
    this.keys = this.keys.filter(k => k.key !== keyToDelete);
    console.log(`[KeyRotator:${this.serviceName}] Key removed from memory.`);

    // Sync to Appwrite (Non-blocking)
    if (this.useDb && keyObj.id) {
      db.deleteDocument(DB_ID, 'api_keys', keyObj.id)
        .catch(e => console.error(`[KeyRotator] DB Delete failed:`, e.message));
    }
  }
}

// Groq keys stay local-only as requested
const groqRotator = new KeyRotator(path.join(__dirname, '../data/groq-keys.json'), 'Groq', true);
// Magic Hour keys use Cloud Sync
const magicHourRotator = new KeyRotator(path.join(__dirname, '../data/magichour-keys.json'), 'MagicHour', false);

module.exports = { groqRotator, magicHourRotator };
