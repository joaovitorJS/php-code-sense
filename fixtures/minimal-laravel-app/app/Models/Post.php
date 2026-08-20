<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * @property int $id
 * @property string $title
 * @property-read \App\Models\PostStatus $status
 * @method static static find(int $id)
 */
class Post extends Model
{
    /** @var string[] */
    protected $fillable = [
        'title',
        'body',
    ];

    public function publish(): void
    {
    }

    public function comments()
    {
        return $this->hasMany(Comment::class);
    }
}
