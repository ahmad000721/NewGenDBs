const db = require('./db');
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static('public'));
app.use(express.json());

// Hardcoded parking slots pool matching your frontend array
const parkingSlots = [
    'A-01', 'A-02', 'A-03', 'A-04', 'A-05',
    'A-06', 'A-07', 'A-08', 'A-09', 'A-10',
    'B-01', 'B-02', 'B-03', 'B-04', 'B-05',
    'B-06', 'B-07', 'B-08', 'B-09', 'B-10'
];

async function markSlotAvailableIfUnused(slotId) {
    await db.query(
        `UPDATE parking_slots s
         SET s.status = 'available'
         WHERE s.id = ?
           AND NOT EXISTS (
               SELECT 1 FROM reservations r WHERE r.slot_id = s.id
           )`,
        [slotId]
    );
}

async function cleanupDuplicateReservations() {
    const [duplicateReservations] = await db.query(`
        SELECT r.id, r.slot_id
        FROM reservations r
        JOIN users u ON r.user_id = u.id
        JOIN (
            SELECT UPPER(TRIM(u.email)) AS plate_number, MIN(r.id) AS keep_id
            FROM reservations r
            JOIN users u ON r.user_id = u.id
            GROUP BY UPPER(TRIM(u.email))
            HAVING COUNT(*) > 1
        ) duplicates ON duplicates.plate_number = UPPER(TRIM(u.email))
        WHERE r.id <> duplicates.keep_id
    `);

    for (const reservation of duplicateReservations) {
        await db.query("DELETE FROM reservations WHERE id = ?", [reservation.id]);
        await markSlotAvailableIfUnused(reservation.slot_id);
    }
}

async function cleanupDuplicateSlotReservations() {
    const [duplicateReservations] = await db.query(`
        SELECT r.id, r.slot_id
        FROM reservations r
        JOIN (
            SELECT slot_id, MIN(id) AS keep_id
            FROM reservations
            GROUP BY slot_id
            HAVING COUNT(*) > 1
        ) duplicates ON duplicates.slot_id = r.slot_id
        WHERE r.id <> duplicates.keep_id
    `);

    for (const reservation of duplicateReservations) {
        await db.query("DELETE FROM reservations WHERE id = ?", [reservation.id]);
        await markSlotAvailableIfUnused(reservation.slot_id);
    }
}

async function ensureUniqueReservationIndexes() {
    const [userIndexRows] = await db.query("SHOW INDEX FROM reservations WHERE Key_name = 'unique_reservation_user'");
    if (userIndexRows.length === 0) {
        await db.query("ALTER TABLE reservations ADD UNIQUE KEY unique_reservation_user (user_id)");
    }

    const [slotIndexRows] = await db.query("SHOW INDEX FROM reservations WHERE Key_name = 'unique_reservation_slot'");
    if (slotIndexRows.length === 0) {
        await db.query("ALTER TABLE reservations ADD UNIQUE KEY unique_reservation_slot (slot_id)");
    }
}

async function initializeDatabase() {
    await db.query(`
        CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(100) NOT NULL,
            email VARCHAR(100) NOT NULL UNIQUE,
            role VARCHAR(30) NOT NULL DEFAULT 'driver',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await db.query(`
        CREATE TABLE IF NOT EXISTS parking_slots (
            id INT AUTO_INCREMENT PRIMARY KEY,
            slot_number VARCHAR(10) NOT NULL UNIQUE,
            floor_level INT NOT NULL DEFAULT 1,
            status ENUM('available', 'occupied') NOT NULL DEFAULT 'available',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await db.query(`
        CREATE TABLE IF NOT EXISTS reservations (
            id INT AUTO_INCREMENT PRIMARY KEY,
            user_id INT NOT NULL,
            slot_id INT NOT NULL,
            vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Car',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (slot_id) REFERENCES parking_slots(id) ON DELETE CASCADE
        )
    `);

    const [reservationColumns] = await db.query("SHOW COLUMNS FROM reservations LIKE 'vehicle_type'");
    if (reservationColumns.length === 0) {
        await db.query("ALTER TABLE reservations ADD COLUMN vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Car' AFTER slot_id");
    }

    await cleanupDuplicateReservations();
    await cleanupDuplicateSlotReservations();
    await ensureUniqueReservationIndexes();

    for (const slot of parkingSlots) {
        await db.query(
            "INSERT INTO parking_slots (slot_number, floor_level, status) VALUES (?, 1, 'available') ON DUPLICATE KEY UPDATE slot_number = VALUES(slot_number)",
            [slot]
        );
    }
}

// --- 1. PARKING ROUTES (CONNECTED TO MYSQL) ---

// Route to get all active parked vehicles 
app.get('/api/vehicles', async (req, res) => {
    try {
        // Fetch reservations and join user/slot details to match frontend keys
        const query = `
            SELECT r.id, u.username AS ownerName, u.email AS plateNumber, 
                   r.vehicle_type AS vehicleType, s.slot_number AS slotNumber 
            FROM reservations r
            JOIN users u ON r.user_id = u.id
            JOIN parking_slots s ON r.slot_id = s.id
            WHERE s.status = 'occupied'
        `;
        const [rows] = await db.query(query);
        res.json(rows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Database error fetching records." });
    }
});

// Route to add a parked vehicle (Admin only)
app.post('/api/vehicles', async (req, res) => {
    const plateNumber = (req.body.plateNumber || '').trim().toUpperCase();
    const ownerName = (req.body.ownerName || '').trim();
    const vehicleType = (req.body.vehicleType || '').trim();

    if (!plateNumber || !ownerName || !vehicleType) {
        return res.status(400).json({ message: "Plate number, owner name, and vehicle type are required." });
    }

    try {
        const [duplicateRows] = await db.query(
            `SELECT r.id, s.slot_number AS slotNumber
             FROM reservations r
             JOIN users u ON r.user_id = u.id
             JOIN parking_slots s ON r.slot_id = s.id
             WHERE s.status = 'occupied' AND UPPER(TRIM(u.email)) = ?
             LIMIT 1`,
            [plateNumber]
        );

        if (duplicateRows.length > 0) {
            return res.status(409).json({
                message: `Vehicle with plate number ${plateNumber} is already parked in slot ${duplicateRows[0].slotNumber}.`
            });
        }

        // 1. Fetch all currently occupied slots from our database
        const [occupiedRows] = await db.query("SELECT slot_number FROM parking_slots WHERE status = 'occupied'");
        const occupiedSlots = occupiedRows.map(row => row.slot_number.toUpperCase());

        // 2. Find the first slot in our layout array that isn't occupied in DB
        const availableSlotNumber = parkingSlots.find(slot => !occupiedSlots.includes(slot));

        if (!availableSlotNumber) {
            return res.status(400).json({ message: "No parking slots available!" });
        }

        // 3. Insert or find the user (mapping plateNumber to email field for simplicity)
        const [userResult] = await db.query(
            "INSERT INTO users (username, email, role) VALUES (?, ?, 'driver') ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)",
            [ownerName, plateNumber]
        );
        const userId = userResult.insertId;

        // 4. Insert or find the physical slot row, setting its status to 'occupied'
        const [slotResult] = await db.query(
            "INSERT INTO parking_slots (slot_number, floor_level, status) VALUES (?, 1, 'occupied') ON DUPLICATE KEY UPDATE status = 'occupied', id=LAST_INSERT_ID(id)",
            [availableSlotNumber]
        );
        const slotId = slotResult.insertId;

        // 5. Create the booking entry in the reservations table
        await db.query(
            "INSERT INTO reservations (user_id, slot_id, vehicle_type) VALUES (?, ?, ?)",
            [userId, slotId, vehicleType]
        );

        res.status(201).json({ 
            message: "Vehicle parked successfully!", 
            vehicle: { plateNumber, ownerName, vehicleType, slotNumber: availableSlotNumber } 
        });

    } catch (err) {
        console.error(err);
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ message: `Vehicle with plate number ${plateNumber} is already parked.` });
        }
        res.status(500).json({ message: "Database failure during vehicle check-in." });
    }
});

// Route to remove a parked vehicle (Admin only)
app.delete('/api/vehicles/:id', async (req, res) => {
    const reservationId = parseInt(req.params.id);

    try {
        // 1. Find the slot tied to this reservation so we can free it up
        const [reservation] = await db.query("SELECT slot_id FROM reservations WHERE id = ?", [reservationId]);

        // 2. Remove reservation entry (Cascade leaves user file intact)
        await db.query("DELETE FROM reservations WHERE id = ?", [reservationId]);

        if (reservation.length > 0) {
            // 3. Set slot status back to 'available' only when no reservation still uses it
            await markSlotAvailableIfUnused(reservation[0].slot_id);
        }

        res.json({ message: "Vehicle removed successfully from slot!" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Database error during vehicle release." });
    }
});


// --- 2. AUTHENTICATION ROUTE ---

const ADMIN_USERNAME = "admin";
const ADMIN_PASSWORD = "password123";

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;

    if (username === ADMIN_USERNAME && password === ADMIN_PASSWORD) {
        res.json({ success: true, message: "Welcome Admin!" });
    } else {
        res.status(401).json({ success: false, message: "Invalid credentials!" });
    }
});

initializeDatabase()
    .then(() => {
        app.listen(PORT, () => {
            console.log(`Parking management server running at http://localhost:${PORT}`);
        });
    })
    .catch((err) => {
        console.error('Failed to initialize database:', err);
        process.exit(1);
    });
