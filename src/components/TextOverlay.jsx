import React, { useState, useCallback } from 'react';

const TextOverlay = ({
texts = [],
onTextAdd,
onTextUpdate,
onTextRemove,
currentTime = 0, // Current playhead position from editor
}) => {
const [showDialog, setShowDialog] = useState(false);
const [editingText, setEditingText] = useState(null);

const [formData, setFormData] = useState({
text: '',
fontSize: 48,
fontFamily: 'Arial',
color: '#FFFFFF',
position: { x: 50, y: 50 },
duration: 5,
startTime: 0,
animation: 'none'
});

const fontFamilies = [
'Arial', 'Helvetica', 'Times New Roman', 'Courier New',
'Georgia', 'Verdana', 'Impact', 'Tahoma'
];

const colors = [
'#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#FFFF00',
'#FF00FF', '#00FFFF', '#FF1493', '#000000', '#FFD700'
];

const openAddDialog = useCallback(() => {
setEditingText(null);
setFormData({
text: '',
fontSize: 48,
fontFamily: 'Arial',
color: '#FFFFFF',
position: { x: 50, y: 50 },
duration: 5,
startTime: Math.round(Math.max(0, currentTime)),
animation: 'none'
});
setShowDialog(true);
}, [currentTime]);

const openEditDialog = useCallback((text) => {
setEditingText(text);
setFormData({
text: text.text,
fontSize: text.fontSize,
fontFamily: text.fontFamily,
color: text.color,
position: text.position || { x: 50, y: 50 },
duration: text.duration,
startTime: text.startTime,
animation: text.animation || 'none'
});
setShowDialog(true);
}, []);

const handleSubmit = useCallback(() => {
if (!formData.text.trim()) {
alert('Please enter text content');
return;
}

const textData = {
...formData,
id: editingText ? editingText.id : Date.now(),
name: editingText ? editingText.name : `Text ${texts.length + 1}`
};

if (editingText && onTextUpdate) {
onTextUpdate(editingText.id, textData);
} else if (onTextAdd) {
onTextAdd(textData);
}

setShowDialog(false);
setEditingText(null);
}, [formData, editingText, texts.length, onTextAdd, onTextUpdate]);

const formatTime = (seconds) => {
const min = Math.floor(seconds / 60);
const sec = Math.floor(seconds % 60);
return `${min}:${sec.toString().padStart(2, '0')}`;
};

return (
<div className="text-overlay-controls">
<div className="text-header">
<h3>Text Overlays ({texts.length})</h3>
<button onClick={openAddDialog} className="add-text-btn">
📝 Add Text Overlay
</button>
</div>

{/* List of active text overlays */}
<div className="text-list">
{texts.length === 0 ? (
<p className="empty-state">No text overlays yet. Click "Add Text Overlay" to begin.</p>
) : (
texts.map(text => (
<div key={text.id} className="text-item">
<div className="text-preview" style={{
color: text.color,
fontSize: Math.min(text.fontSize / 3, 18),
fontFamily: text.fontFamily,
fontWeight: text.fontFamily === 'Impact' ? 'bold' : 'normal'
}}>
{text.text.length > 35 ? text.text.substring(0, 32) + '...' : text.text}
</div>
<div className="text-meta">
{formatTime(text.startTime)} — {formatTime(text.startTime + text.duration)}
{text.animation === 'roll-up' ? ' · Rolling credits' : ''}
</div>
<div className="text-actions">
<button onClick={() => openEditDialog(text)} className="edit-btn">Edit</button>
<button onClick={() => onTextRemove(text.id)} className="delete-btn">Delete</button>
</div>
</div>
))
)}
</div>

{/* Add/Edit Dialog */}
{showDialog && (
<div className="text-dialog-overlay">
<div className="text-dialog">
<div className="dialog-header">
<h4>{editingText ? 'Edit Text Overlay' : 'Add Text Overlay'}</h4>
<button onClick={() => setShowDialog(false)} className="close-btn">✕</button>
</div>

<div className="dialog-content">
<div className="text-input-section">
<label>Text Content</label>
<textarea
value={formData.text}
onChange={(e) => setFormData(prev => ({ ...prev, text: e.target.value }))}
placeholder="Enter your text here..."
className="text-input"
rows={4}
/>
</div>

<div className="text-properties">
<div className="property-group">
<label>Font Family</label>
<select
value={formData.fontFamily}
onChange={(e) => setFormData(prev => ({ ...prev, fontFamily: e.target.value }))}
className="font-select"
>
{fontFamilies.map(font => (
<option key={font} value={font}>{font}</option>
))}
</select>
</div>

<div className="property-group">
<label>Font Size</label>
<div className="font-size-control">
<input
type="range"
min="16"
max="128"
value={formData.fontSize}
onChange={(e) => setFormData(prev => ({ ...prev, fontSize: parseInt(e.target.value) }))}
className="font-size-slider"
/>
<span className="font-size-value">{formData.fontSize}px</span>
</div>
</div>

<div className="property-group">
<label>Text Color</label>
<div className="color-picker">
{colors.map(color => (
<button
key={color}
className={`color-option ${formData.color === color ? 'selected' : ''}`}
style={{ backgroundColor: color }}
onClick={() => setFormData(prev => ({ ...prev, color }))}
/>
))}
</div>
</div>

<div className="property-group">
<label>Animation</label>
<select
value={formData.animation}
onChange={(e) => setFormData(prev => ({ ...prev, animation: e.target.value }))}
className="font-select"
>
<option value="none">Static</option>
<option value="roll-up">Roll up (credits)</option>
</select>
{formData.animation === 'roll-up' && (
<p className="muted">
The text scrolls from below the frame to above it across the
duration, centered — one credit per line. Applied during export;
the Position setting is ignored for rolling credits.
</p>
)}
</div>

<div className="property-group">
<label>Position (%)</label>
<div className="position-controls">
<div className="position-input">
<label>X:</label>
<input
type="number"
min="0"
max="100"
value={formData.position.x}
onChange={(e) => setFormData(prev => ({
...prev,
position: { ...prev.position, x: parseInt(e.target.value) }
}))}
className="position-input-field"
/>
</div>
<div className="position-input">
<label>Y:</label>
<input
type="number"
min="0"
max="100"
value={formData.position.y}
onChange={(e) => setFormData(prev => ({
...prev,
position: { ...prev.position, y: parseInt(e.target.value) }
}))}
className="position-input-field"
/>
</div>
</div>
</div>

<div className="property-group">
<label>Duration (seconds)</label>
<div className="duration-control">
<input
type="number"
min="0.5"
max="60"
step="0.5"
value={formData.duration}
onChange={(e) => setFormData(prev => ({ ...prev, duration: parseFloat(e.target.value) }))}
className="duration-input"
/>
<span className="duration-value">{formatTime(formData.duration)}</span>
</div>
</div>

<div className="property-group">
<label>Start Time</label>
<div className="duration-control">
<input
type="number"
min="0"
max="600"
step="0.5"
value={formData.startTime}
onChange={(e) => setFormData(prev => ({ ...prev, startTime: parseFloat(e.target.value) }))}
className="duration-input"
/>
<span className="duration-value">{formatTime(formData.startTime)}</span>
</div>
</div>
</div>

<div className="dialog-actions">
<button onClick={() => setShowDialog(false)} className="cancel-btn">
Cancel
</button>
<button onClick={handleSubmit} className="apply-btn">
{editingText ? 'Save Changes' : 'Add Text Overlay'}
</button>
</div>
</div>
</div>
</div>
)}
</div>
);
};

export default TextOverlay;
