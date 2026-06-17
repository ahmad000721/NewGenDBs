

CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(100) NOT NULL,
    email VARCHAR(100) NOT NULL UNIQUE,
    role VARCHAR(30) NOT NULL DEFAULT 'driver',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS parking_slots (
    id INT AUTO_INCREMENT PRIMARY KEY,
    slot_number VARCHAR(10) NOT NULL UNIQUE,
    floor_level INT NOT NULL DEFAULT 1,
    status ENUM('available', 'occupied') NOT NULL DEFAULT 'available',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS reservations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    slot_id INT NOT NULL,
    vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Car',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (slot_id) REFERENCES parking_slots(id) ON DELETE CASCADE
);


ALTER TABLE reservations
ADD COLUMN vehicle_type VARCHAR(50) NOT NULL DEFAULT 'Car' AFTER slot_id;


-- 2. INSERT QUERIES


-- Insert a parking slot.
INSERT INTO parking_slots (slot_number, floor_level, status)
VALUES ('A-01', 1, 'available')
ON DUPLICATE KEY UPDATE slot_number = VALUES(slot_number);

-- Insert a user/driver.
INSERT INTO users (username, email, role)
VALUES ('Driver Name', 'ABC-123', 'driver')
ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id);

-- Insert or update a parking slot as occupied.
INSERT INTO parking_slots (slot_number, floor_level, status)
VALUES ('A-01', 1, 'occupied')
ON DUPLICATE KEY UPDATE status = 'occupied', id = LAST_INSERT_ID(id);

-- Create a reservation.
INSERT INTO reservations (user_id, slot_id, vehicle_type)
VALUES (1, 1, 'Car');



--SELECT QUERIES


SELECT slot_number
FROM parking_slots
WHERE status = 'occupied';

-- Get all active parked vehicles with driver and slot details.
SELECT
    r.id,
    u.username AS ownerName,
    u.email AS plateNumber,
    r.vehicle_type AS vehicleType,
    s.slot_number AS slotNumber
FROM reservations r
JOIN users u ON r.user_id = u.id
JOIN parking_slots s ON r.slot_id = s.id
WHERE s.status = 'occupied';

-- Find the slot connected to a reservation.
SELECT slot_id
FROM reservations
WHERE id = 1;


-- =========================
-- 4. UPDATE QUERIES
-- =========================

-- Mark a parking slot as available.
UPDATE parking_slots
SET status = 'available'
WHERE id = 1;

-- Mark a parking slot as occupied.
UPDATE parking_slots
SET status = 'occupied'
WHERE id = 1;


-- =========================
-- 5. DELETE QUERIES
-- =========================

-- Delete a reservation.
DELETE FROM reservations
WHERE id = 1;


-- =========================
-- 6. OPTIONAL INDEXES
-- =========================

-- These indexes can improve searching/filtering performance.
CREATE INDEX idx_parking_slots_status ON parking_slots(status);
CREATE INDEX idx_reservations_user_id ON reservations(user_id);
CREATE INDEX idx_reservations_slot_id ON reservations(slot_id);

-- These unique indexes enforce one active reservation per plate/user and one vehicle per slot.
ALTER TABLE reservations ADD UNIQUE KEY unique_reservation_user (user_id);
ALTER TABLE reservations ADD UNIQUE KEY unique_reservation_slot (slot_id);
